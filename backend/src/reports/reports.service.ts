import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { StationsService } from '../stations/stations.service.js';
import { lockStationLiveStatus } from '../stations/station-live-status.lock.js';
import { EventMergingService, MergedFeedCard, FeedCardType } from './event-merging.service.js';
import {
  CreateReportDto,
  CategorySubCategoryMap,
} from './dto/create-report.dto.js';
import { QueryReportDto } from './dto/query-report.dto.js';
import {
  DisruptionReport,
  ReportCategory,
  ReportSubCategory,
  ReportStatus,
  InfrastructureFaultSubType,
} from '@prisma/client';

export type DirectionScope = 'NONE' | 'ONE_WAY' | 'BOTH';
export type MergeScope = 'NONE' | 'LINE_SCOPED' | 'STATION_WIDE';

export interface DisruptionDefaults {
  directionScope: DirectionScope;
  isLineBlocked: boolean;
  mergeScope: MergeScope;
}

export function getDisruptionDefaults(
  subCategory: ReportSubCategory,
  subType: InfrastructureFaultSubType | null,
  isStationClosed: boolean,
): DisruptionDefaults {
  switch (subCategory) {
    case ReportSubCategory.TRACK_INCIDENT:
      return {
        directionScope: 'BOTH',
        isLineBlocked: true,
        mergeScope: isStationClosed ? 'STATION_WIDE' : 'LINE_SCOPED',
      };
    case ReportSubCategory.INFRASTRUCTURE_FAULT:
      if (subType === InfrastructureFaultSubType.POWER_OUTAGE) {
        return {
          directionScope: 'NONE',
          isLineBlocked: false,
          mergeScope: isStationClosed ? 'STATION_WIDE' : 'NONE',
        };
      }
      if (subType === InfrastructureFaultSubType.ROLLING_STOCK_BREAKDOWN) {
        return {
          directionScope: 'ONE_WAY',
          isLineBlocked: true,
          mergeScope: isStationClosed ? 'STATION_WIDE' : 'LINE_SCOPED',
        };
      }
      // SIGNAL_FAILURE | BROKEN_SWITCH | TRACTION_POWER
      return {
        directionScope: 'BOTH',
        isLineBlocked: true,
        mergeScope: isStationClosed ? 'STATION_WIDE' : 'LINE_SCOPED',
      };
    case ReportSubCategory.FLOOD_WEATHER:
      return {
        directionScope: 'BOTH',
        isLineBlocked: true,
        mergeScope: isStationClosed ? 'STATION_WIDE' : 'LINE_SCOPED',
      };
    case ReportSubCategory.FIRE_HAZARD:
      return {
        directionScope: 'BOTH',
        isLineBlocked: true,
        mergeScope: 'STATION_WIDE',
      };
    case ReportSubCategory.PUBLIC_SECURITY:
      return {
        directionScope: 'BOTH',
        isLineBlocked: isStationClosed,
        mergeScope: 'STATION_WIDE',
      };
    case ReportSubCategory.OTHERS:
    default:
      return {
        directionScope: 'BOTH',
        isLineBlocked: isStationClosed,
        mergeScope: isStationClosed ? 'STATION_WIDE' : 'LINE_SCOPED',
      };
  }
}

export type DisruptionAlertCard = MergedFeedCard;
export type { MergedFeedCard, FeedCardType };

const TTL_MAP: Record<ReportCategory, number> = {
  [ReportCategory.CROWD]: 15 * 60 * 1000,
  [ReportCategory.DELAY]: 45 * 60 * 1000,
  [ReportCategory.FACILITY]: 2 * 60 * 60 * 1000, // Per-user anti-spam cooldown
  [ReportCategory.DISRUPTION]: 2 * 60 * 60 * 1000,
};

const FACILITY_STATE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7-day state expiry

function getCrowdBucket(
  subCategory: ReportSubCategory,
): 'low' | 'medium' | 'high' | 'very_high' {
  switch (subCategory) {
    case ReportSubCategory.LOW:
      return 'low';
    case ReportSubCategory.NORMAL:
      return 'medium';
    case ReportSubCategory.HIGH:
      return 'high';
    case ReportSubCategory.VERY_HIGH:
      return 'very_high';
    default:
      return 'medium';
  }
}

export function addTopNote(
  existingNotes: string[] | undefined,
  newNote: string | null | undefined,
): string[] {
  const current = Array.isArray(existingNotes) ? existingNotes : [];
  if (!newNote || !newNote.trim()) {
    return current;
  }
  const cleanNote = newNote.trim();
  // Deduplicate case-insensitively
  const filtered = current.filter(
    (n) => n.trim().toLowerCase() !== cleanNote.toLowerCase(),
  );
  return [cleanNote, ...filtered].slice(0, 3);
}

export function formatSubCategoryHeadline(
  stationName: string,
  subCategory: string,
): string {
  const titles: Record<string, string> = {
    TRACK_INCIDENT: 'Kendala Jalur Rel',
    INFRASTRUCTURE_FAULT: 'Gangguan Infrastruktur',
    FLOOD_WEATHER: 'Banjir / Cuaca Ekstrem',
    FIRE_HAZARD: 'Bahaya Kebakaran / Asap',
    PUBLIC_SECURITY: 'Gangguan Keamanan / Publik',
    OTHERS: 'Kendala Operasional',
  };
  const label = titles[subCategory] || subCategory.replace(/_/g, ' ');
  return `${label} di ${stationName}`;
}

function pruneExpiredStateEntries(
  state: Record<string, any>,
  now: Date,
  fallbackTtlMs?: number,
): void {
  const nowMs = now.getTime();
  for (const [key, entry] of Object.entries(state)) {
    if (!entry || typeof entry !== 'object') {
      delete state[key];
      continue;
    }
    if (entry.expiresAt) {
      const expiresMs = new Date(entry.expiresAt).getTime();
      if (!Number.isNaN(expiresMs) && expiresMs <= nowMs) {
        delete state[key];
      }
      continue;
    }
    if (fallbackTtlMs && entry.lastReportedAt) {
      const reportedMs = new Date(entry.lastReportedAt).getTime();
      if (!Number.isNaN(reportedMs) && nowMs - reportedMs > fallbackTtlMs) {
        delete state[key];
      }
    }
  }
}

function normalizeLineToken(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^(krl|mrt|lrt|tj|lrtjkt|lrtjbk)[-\s]+/i, '')
    .replace(/[\s_-]+line$/i, '')
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function findMatchingStationLine(
  lineInput: string,
  stationLines: string[],
): string | null {
  const cleanInput = normalizeLineToken(lineInput);
  if (!cleanInput) {
    return null;
  }
  return (
    stationLines.find((l) => normalizeLineToken(l) === cleanInput) ?? null
  );
}

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stationsService: StationsService,
    private readonly eventMergingService: EventMergingService,
  ) {}

  /**
   * POST /report
   * Atomic Write Engine (inside prisma.$transaction):
   * 1. Validate subCategory belongs to category.
   * 2. 500m Haversine geofence verification.
   * 3. Strict DELAY validation: destinationStationId + lineName required and validated.
   * 4. Idempotency & Anti-Spam: Check DisruptionReport for active record within TTL window.
   * 5. Materialize into StationLiveStatus (upsert on stationId) with standardized topNotes[].
   */
  async createReport(userId: string, dto: CreateReportDto) {
    // 1. Strict Category <-> SubCategory validation
    const allowedSubCategories = CategorySubCategoryMap[dto.category];
    if (!allowedSubCategories || !allowedSubCategories.includes(dto.subCategory)) {
      throw new BadRequestException(
        `subCategory "${dto.subCategory}" is not allowed for category "${dto.category}". Valid options: ${allowedSubCategories?.join(', ') || 'none'}`,
      );
    }

    // 2. Target station existence and 500m Haversine Geofence Check
    const station = await this.stationsService.findOne(dto.stationId);
    const distanceMeters = this.stationsService.calculateHaversineDistanceMeters(
      dto.userLatitude,
      dto.userLongitude,
      station.latitude,
      station.longitude,
    );

    const MAX_GEOFENCE_METERS = 500;
    if (distanceMeters > MAX_GEOFENCE_METERS) {
      throw new BadRequestException(
        `You are outside the required 500m radius of station "${station.name}" (${distanceMeters}m away). Live reports can only be submitted within station radius.`,
      );
    }

    // 3. Strict DELAY validation & canonical lineName resolution
    const rawLineInput = (dto.lineName || dto.lineId)?.trim() || null;
    const stationLines = station.lineNames || [];
    const matchedStationLine =
      rawLineInput && stationLines.length > 0
        ? findMatchingStationLine(rawLineInput, stationLines)
        : null;
    const lineInput = matchedStationLine ?? rawLineInput;
    let validatedDestStation: any = null;

    // Validate optional subType & direction rules for DISRUPTION
    let resolvedSubType: InfrastructureFaultSubType | null = null;
    if (dto.category === ReportCategory.DISRUPTION) {
      if (dto.subCategory === ReportSubCategory.INFRASTRUCTURE_FAULT) {
        if (!dto.subType) {
          throw new BadRequestException(
            `subType is required for INFRASTRUCTURE_FAULT. Valid options: ${Object.values(InfrastructureFaultSubType).join(', ')}`,
          );
        }
        resolvedSubType = dto.subType;
      } else if (dto.subType) {
        throw new BadRequestException(
          `subType is only allowed when subCategory is INFRASTRUCTURE_FAULT.`,
        );
      }

      if (
        rawLineInput &&
        stationLines.length > 0 &&
        !matchedStationLine
      ) {
        throw new BadRequestException(
          `Station "${station.name}" does not serve line "${rawLineInput}". Served lines: ${stationLines.join(', ')}`,
        );
      }

      // ROLLING_STOCK_BREAKDOWN is ONE_WAY and bound to destinationStationId
      if (
        resolvedSubType === InfrastructureFaultSubType.ROLLING_STOCK_BREAKDOWN
      ) {
        if (!dto.destinationStationId || !dto.destinationStationId.trim()) {
          throw new BadRequestException(
            'destinationStationId is required for INFRASTRUCTURE_FAULT with subType ROLLING_STOCK_BREAKDOWN.',
          );
        }
        validatedDestStation = await this.prisma.station.findUnique({
          where: { id: dto.destinationStationId.trim() },
        });
        if (!validatedDestStation) {
          throw new BadRequestException(
            `Destination station with ID "${dto.destinationStationId}" was not found.`,
          );
        }
      }
    } else if (dto.subType) {
      throw new BadRequestException(
        'subType is only allowed when category is DISRUPTION and subCategory is INFRASTRUCTURE_FAULT.',
      );
    }

    if (dto.category === ReportCategory.DELAY) {
      if (!dto.destinationStationId || !dto.destinationStationId.trim()) {
        throw new BadRequestException(
          'destinationStationId is required when reporting a DELAY.',
        );
      }

      if (!rawLineInput) {
        throw new BadRequestException(
          'lineName is required when reporting a DELAY.',
        );
      }

      // Check destination station exists
      validatedDestStation = await this.prisma.station.findUnique({
        where: { id: dto.destinationStationId.trim() },
      });

      if (!validatedDestStation) {
        throw new BadRequestException(
          `Destination station with ID "${dto.destinationStationId}" was not found.`,
        );
      }

      // Check line against station.lineNames if configured
      if (stationLines.length > 0 && !matchedStationLine) {
        throw new BadRequestException(
          `Station "${station.name}" does not serve line "${rawLineInput}". Served lines: ${stationLines.join(', ')}`,
        );
      }

      // Check destination against station.validDestinations if configured
      const validDestinations = Array.isArray(station.validDestinations)
        ? (station.validDestinations as any[])
        : [];

      if (validDestinations.length > 0) {
        const cleanInput = normalizeLineToken(lineInput!);
        const isValidDest = validDestinations.some((d) => {
          const matchesStation =
            d === validatedDestStation.id ||
            d?.id === validatedDestStation.id ||
            d?.destinationStationId === validatedDestStation.id ||
            (typeof d === 'string' &&
              d.toLowerCase() === validatedDestStation.name.toLowerCase()) ||
            d?.name?.toLowerCase() === validatedDestStation.name.toLowerCase() ||
            d?.destinationName?.toLowerCase() ===
              validatedDestStation.name.toLowerCase();

          if (!matchesStation) {
            return false;
          }

          // If entry specifies lineName and user supplied a line, ensure the line matches strictly
          if (d?.lineName) {
            const cleanDestLine = normalizeLineToken(d.lineName);
            return Boolean(cleanInput) && cleanInput === cleanDestLine;
          }

          return true;
        });

        if (!isValidDest) {
          throw new BadRequestException(
            `Station "${validatedDestStation.name}" is not a valid destination/terminus for "${station.name}".`,
          );
        }
      }
    }

    const now = new Date();
    const cooldownMs = TTL_MAP[dto.category];
    const stateTtlMs =
      dto.category === ReportCategory.FACILITY
        ? FACILITY_STATE_TTL_MS
        : cooldownMs;
    const windowStart = new Date(now.getTime() - cooldownMs);
    const expiresAt = new Date(now.getTime() + stateTtlMs);

    return this.prisma.$transaction(async (tx) => {
      // Lock the station's materialized status row first so concurrent reports,
      // crowd vote shifts, and resolutions are serialized per station.
      const liveStatus = await lockStationLiveStatus(tx, dto.stationId, true);

      // 4. Idempotency & Anti-Spam check
      const whereClause: any = {
        userId,
        stationId: dto.stationId,
        category: dto.category,
        isResolution: false,
        createdAt: { gte: windowStart },
      };

      if (dto.category === ReportCategory.DELAY) {
        whereClause.lineId = lineInput;
        whereClause.destinationStationId = dto.destinationStationId?.trim() || null;
      } else if (
        dto.category === ReportCategory.FACILITY ||
        dto.category === ReportCategory.DISRUPTION
      ) {
        whereClause.subCategory = dto.subCategory;
        if (dto.category === ReportCategory.DISRUPTION && resolvedSubType) {
          whereClause.subType = resolvedSubType;
        }
      }

      const existingReport = await tx.disruptionReport.findFirst({
        where: whereClause,
        orderBy: { createdAt: 'desc' },
      });

      if (existingReport) {
        // CROWD branch: update vote and adjust counters
        if (dto.category === ReportCategory.CROWD) {
          const oldBucket = getCrowdBucket(existingReport.subCategory);
          const newBucket = getCrowdBucket(dto.subCategory);

          const updatedReport = await tx.disruptionReport.update({
            where: { id: existingReport.id },
            data: {
              subCategory: dto.subCategory,
              note: dto.note !== undefined ? (dto.note?.trim() || null) : existingReport.note,
              userLatitude: dto.userLatitude,
              userLongitude: dto.userLongitude,
              expiresAt,
            },
          });

          const crowdState = (liveStatus?.crowdState as Record<string, any>) || {
            low: 0,
            medium: 0,
            high: 0,
            very_high: 0,
          };

          if (oldBucket !== newBucket) {
            crowdState[oldBucket] = Math.max(0, (Number(crowdState[oldBucket]) || 1) - 1);
            crowdState[newBucket] = (Number(crowdState[newBucket]) || 0) + 1;
          }
          crowdState.updatedAt = now.toISOString();

          await tx.stationLiveStatus.upsert({
            where: { stationId: dto.stationId },
            create: {
              stationId: dto.stationId,
              crowdState,
              delayState: {},
              facilityState: {},
              disruptionState: {},
            },
            update: {
              crowdState,
            },
          });

          return {
            status: 'SUCCESS',
            action: 'CROWD_VOTE_UPDATED',
            report: updatedReport,
          };
        }

        // DELAY, FACILITY, DISRUPTION branch: return 200 OK with ALREADY_REPORTED
        return {
          status: 'ALREADY_REPORTED',
          message: `You have already submitted an active ${dto.category.toLowerCase()} report for this target.`,
        };
      }

      // 5. Create DisruptionReport row (Audit Log)
      const reportStatus =
        dto.category === ReportCategory.DISRUPTION
          ? ReportStatus.PENDING_QUORUM
          : ReportStatus.ACTIVE;

      const isStationClosedReport =
        dto.category === ReportCategory.DISRUPTION
          ? Boolean(dto.isStationClosed ?? dto.isSkippedOrClosed ?? false)
          : false;

      const isLineBlockedReport =
        dto.category === ReportCategory.DISRUPTION
          ? (dto.isLineBlocked ?? null)
          : null;

      let newReport = await tx.disruptionReport.create({
        data: {
          userId,
          stationId: dto.stationId,
          category: dto.category,
          subCategory: dto.subCategory,
          subType: resolvedSubType,
          note: dto.note?.trim() || null,
          lineId: lineInput,
          destinationStationId: dto.destinationStationId?.trim() || null,
          isSkippedOrClosed: isStationClosedReport,
          isLineBlocked: isLineBlockedReport,
          isResolution: false,
          userLatitude: dto.userLatitude,
          userLongitude: dto.userLongitude,
          status: reportStatus,
          expiresAt,
        },
      });

      // 6. Materialize into StationLiveStatus with standardized topNotes[] (using locked row)
      const crowdState = (liveStatus?.crowdState as Record<string, any>) || {
        low: 0,
        medium: 0,
        high: 0,
        very_high: 0,
      };
      const delayState = (liveStatus?.delayState as Record<string, any>) || {};
      const facilityState = (liveStatus?.facilityState as Record<string, any>) || {};
      const disruptionState = (liveStatus?.disruptionState as Record<string, any>) || {};

      // Prune expired JSON keys on write to prevent unbounded state bloat
      pruneExpiredStateEntries(delayState, now);
      pruneExpiredStateEntries(facilityState, now, FACILITY_STATE_TTL_MS);
      pruneExpiredStateEntries(disruptionState, now);

      if (dto.category === ReportCategory.CROWD) {
        const bucket = getCrowdBucket(dto.subCategory);
        crowdState[bucket] = (Number(crowdState[bucket]) || 0) + 1;
        crowdState.updatedAt = now.toISOString();
      } else if (dto.category === ReportCategory.DELAY) {
        // No ALL:ALL fallback: lineInput and destinationStationId are guaranteed
        const delayKey = `${lineInput}:${validatedDestStation.id}`;
        const existingDelay = delayState[delayKey];
        const isExistingDelayActive =
          existingDelay?.expiresAt && new Date(existingDelay.expiresAt) > now;

        const currentDelay = isExistingDelayActive
          ? existingDelay
          : {
              lineName: lineInput,
              lineId: lineInput,
              destinationStationId: validatedDestStation.id,
              destinationName: validatedDestStation.name,
              minorCount: 0,
              mediumCount: 0,
              majorCount: 0,
              resolvedCount: 0,
              topNotes: [],
              expiresAt: expiresAt.toISOString(),
            };

        if (dto.subCategory === ReportSubCategory.MINOR) {
          currentDelay.minorCount = (Number(currentDelay.minorCount) || 0) + 1;
        } else if (dto.subCategory === ReportSubCategory.MEDIUM) {
          currentDelay.mediumCount = (Number(currentDelay.mediumCount) || 0) + 1;
        } else if (dto.subCategory === ReportSubCategory.MAJOR) {
          currentDelay.majorCount = (Number(currentDelay.majorCount) || 0) + 1;
        }

        // Deduplicate and cap topNotes to 3
        currentDelay.topNotes = addTopNote(currentDelay.topNotes, dto.note);
        currentDelay.expiresAt = expiresAt.toISOString();
        delayState[delayKey] = currentDelay;
      } else if (dto.category === ReportCategory.FACILITY) {
        const facilityKey = dto.subCategory;
        const existingFacility = facilityState[facilityKey];
        const isExistingActive =
          existingFacility &&
          (existingFacility.expiresAt
            ? new Date(existingFacility.expiresAt) > now
            : existingFacility.lastReportedAt
              ? now.getTime() - new Date(existingFacility.lastReportedAt).getTime() <=
                FACILITY_STATE_TTL_MS
              : false);

        const currentFacility = isExistingActive
          ? existingFacility
          : {
              subCategory: dto.subCategory,
              reportCount: 0,
              resolvedCount: 0,
              status: 'PENDING_QUORUM',
              topNote: null,
              topNotes: [],
              lastReportedAt: now.toISOString(),
              expiresAt: expiresAt.toISOString(),
            };

        currentFacility.reportCount = (Number(currentFacility.reportCount) || 0) + 1;
        currentFacility.status =
          currentFacility.reportCount >= 3 ? 'BROKEN' : 'PENDING_QUORUM';

        // Standardize topNotes array (deduplicated, max 3)
        currentFacility.topNotes = addTopNote(currentFacility.topNotes, dto.note);
        currentFacility.topNote = currentFacility.topNotes[0] || null;
        currentFacility.lastReportedAt = now.toISOString();
        currentFacility.expiresAt = expiresAt.toISOString();
        facilityState[facilityKey] = currentFacility;
      } else if (dto.category === ReportCategory.DISRUPTION) {
        const disruptionKey = resolvedSubType
          ? `${dto.subCategory}:${resolvedSubType}`
          : dto.subCategory;
        const existingDisruption = disruptionState[disruptionKey];
        const isExistingDisruptionActive =
          existingDisruption?.expiresAt &&
          new Date(existingDisruption.expiresAt) > now;

        // Rolling 2h window: count only non-expired reports belonging to this incident window.
        // If starting fresh (expired or previously cleared), seed strictly from this new report.
        const windowRows = isExistingDisruptionActive
          ? await tx.disruptionReport.findMany({
              where: {
                stationId: dto.stationId,
                category: ReportCategory.DISRUPTION,
                subCategory: dto.subCategory,
                ...(resolvedSubType ? { subType: resolvedSubType } : {}),
                isResolution: false,
                expiresAt: { gt: now },
                ...(existingDisruption.startedAt
                  ? { createdAt: { gte: new Date(existingDisruption.startedAt) } }
                  : {}),
              },
              select: {
                id: true,
                status: true,
                isSkippedOrClosed: true,
                isLineBlocked: true,
                expiresAt: true,
                lineId: true,
                destinationStationId: true,
              },
            })
          : [
              {
                id: newReport.id,
                status: newReport.status,
                isSkippedOrClosed: isStationClosedReport,
                isLineBlocked: isLineBlockedReport,
                expiresAt,
                lineId: lineInput,
                destinationStationId: dto.destinationStationId?.trim() || null,
              },
            ];

        // Ensure the newly created report is always represented even if DB mocks omit it
        if (
          isExistingDisruptionActive &&
          !windowRows.some((r) => r.id === newReport.id)
        ) {
          windowRows.push({
            id: newReport.id,
            status: newReport.status,
            isSkippedOrClosed: isStationClosedReport,
            isLineBlocked: isLineBlockedReport,
            expiresAt,
            lineId: lineInput,
            destinationStationId: dto.destinationStationId?.trim() || null,
          });
        }

        const reportCount = windowRows.length;
        const isQuorumReached = reportCount >= 3;
        const stationClosedCount = windowRows.filter((r) => r.isSkippedOrClosed).length;
        const isStationClosed = stationClosedCount >= 3;
        const lineBlockedVotes = windowRows.filter((r) => r.isLineBlocked === true).length;

        const defaults = getDisruptionDefaults(
          dto.subCategory,
          resolvedSubType,
          isStationClosed,
        );

        // PUBLIC_SECURITY / OTHERS default to isLineBlocked=false unless 3 votes flag it true
        // (or station is closed). POWER_OUTAGE stays station-only (false).
        const isLineBlocked =
          dto.subCategory === ReportSubCategory.PUBLIC_SECURITY ||
          dto.subCategory === ReportSubCategory.OTHERS
            ? defaults.isLineBlocked || lineBlockedVotes >= 3
            : defaults.isLineBlocked;

        const affectedLineIds = Array.from(
          new Set(
            windowRows
              .map((r) => r.lineId)
              .filter((id): id is string => Boolean(id)),
          ),
        );
        const latestExpiresAt = new Date(
          Math.max(...windowRows.map((r) => new Date(r.expiresAt).getTime())),
        );

        // Promote PENDING_QUORUM audit rows to ACTIVE once quorum is reached
        if (isQuorumReached) {
          const pendingIds = windowRows
            .filter((r) => r.status === ReportStatus.PENDING_QUORUM)
            .map((r) => r.id);

          if (pendingIds.length > 0) {
            await tx.disruptionReport.updateMany({
              where: { id: { in: pendingIds } },
              data: { status: ReportStatus.ACTIVE },
            });
            if (pendingIds.includes(newReport.id)) {
              newReport = { ...newReport, status: ReportStatus.ACTIVE };
            }
          }
        }

        const baseDisruption = isExistingDisruptionActive
          ? existingDisruption
          : {
              subCategory: dto.subCategory,
              subType: resolvedSubType,
              reportCount: 0,
              resolvedCount: 0,
              status: 'PENDING_QUORUM',
              isStationClosed: false,
              isSkippedOrClosed: false,
              isLineBlocked: defaults.isLineBlocked,
              directionScope: defaults.directionScope,
              mergeScope: defaults.mergeScope,
              destinationStationId:
                resolvedSubType === InfrastructureFaultSubType.ROLLING_STOCK_BREAKDOWN
                  ? (validatedDestStation?.id ?? null)
                  : null,
              affectedLineIds: [],
              topNote: null,
              topNotes: [],
              startedAt: now.toISOString(),
              expiresAt: latestExpiresAt.toISOString(),
            };

        const currentDisruption = {
          ...baseDisruption,
          subType: resolvedSubType,
          reportCount,
          status: isQuorumReached ? 'ACTIVE' : 'PENDING_QUORUM',
          isStationClosed,
          isSkippedOrClosed: isStationClosed,
          isLineBlocked,
          directionScope: defaults.directionScope,
          mergeScope: defaults.mergeScope,
          destinationStationId:
            resolvedSubType === InfrastructureFaultSubType.ROLLING_STOCK_BREAKDOWN
              ? (validatedDestStation?.id ?? baseDisruption.destinationStationId ?? null)
              : null,
          affectedLineIds,
          topNotes: addTopNote(baseDisruption.topNotes, dto.note),
          expiresAt: latestExpiresAt.toISOString(),
        };
        currentDisruption.topNote = currentDisruption.topNotes[0] || null;
        disruptionState[disruptionKey] = currentDisruption;
      }

      await tx.stationLiveStatus.upsert({
        where: { stationId: dto.stationId },
        create: {
          stationId: dto.stationId,
          crowdState,
          delayState,
          facilityState,
          disruptionState,
        },
        update: {
          crowdState,
          delayState,
          facilityState,
          disruptionState,
        },
      });

      // 7. Reward commuter points
      if (userId) {
        await tx.user
          .update({
            where: { id: userId },
            data: { points: { increment: 10 } },
          })
          .catch(() => null);
      }

      return {
        status: 'SUCCESS',
        report: newReport,
      };
    });
  }

  /**
   * GET /report/feed/global
   * Topology-First Causal Event Merging Pipeline
   * Synthesizes unified, non-duplicative Feed Cards:
   * (SINGLE_STATION | CORRIDOR_EVENT | MULTI_LINE_EVENT | MASSIVE_DELAY_EVENT)
   * using transit graph topology (E_line ∪ E_transfer) and causal specificity priority.
   */
  async getGlobalFeed(): Promise<MergedFeedCard[]> {
    const now = new Date();
    const [allStations, liveStatuses, activeCrowdGroups, activeDelayGroups] =
      await Promise.all([
        this.prisma.station.findMany(),
        this.prisma.stationLiveStatus.findMany({
          include: {
            station: true,
          },
        }),
        this.prisma.disruptionReport.groupBy({
          by: ['stationId', 'subCategory'],
          where: {
            category: ReportCategory.CROWD,
            status: ReportStatus.ACTIVE,
            isResolution: false,
            expiresAt: { gt: now },
          },
          _count: { _all: true },
          _max: { updatedAt: true },
        }),
        this.prisma.disruptionReport.groupBy({
          by: ['stationId', 'lineId', 'destinationStationId', 'subCategory'],
          where: {
            category: ReportCategory.DELAY,
            status: ReportStatus.ACTIVE,
            isResolution: false,
            expiresAt: { gt: now },
          },
          _count: { _all: true },
          _max: { expiresAt: true },
        }),
      ]);

    const rollingCrowdByStation = new Map<string, Record<string, any>>();
    for (const group of activeCrowdGroups) {
      const current = rollingCrowdByStation.get(group.stationId) || {
        low: 0,
        medium: 0,
        high: 0,
        very_high: 0,
        updatedAt: null as string | null,
      };
      const bucket = getCrowdBucket(group.subCategory);
      current[bucket] += group._count._all;
      const maxDate = group._max?.updatedAt
        ? new Date(group._max.updatedAt).toISOString()
        : null;
      if (maxDate && (!current.updatedAt || maxDate > current.updatedAt)) {
        current.updatedAt = maxDate;
      }
      rollingCrowdByStation.set(group.stationId, current);
    }

    const rollingDelaysByStation = new Map<
      string,
      Map<
        string,
        {
          minorCount: number;
          mediumCount: number;
          majorCount: number;
          expiresAt: string | null;
        }
      >
    >();
    for (const group of activeDelayGroups) {
      if (!group.lineId || !group.destinationStationId) continue;
      const key = `${group.lineId}:${group.destinationStationId}`;
      const stationMap = rollingDelaysByStation.get(group.stationId) || new Map();
      const current = stationMap.get(key) || {
        minorCount: 0,
        mediumCount: 0,
        majorCount: 0,
        expiresAt: null as string | null,
      };
      if (group.subCategory === ReportSubCategory.MINOR) {
        current.minorCount += group._count._all;
      } else if (group.subCategory === ReportSubCategory.MEDIUM) {
        current.mediumCount += group._count._all;
      } else if (group.subCategory === ReportSubCategory.MAJOR) {
        current.majorCount += group._count._all;
      }
      const maxExp = group._max?.expiresAt
        ? new Date(group._max.expiresAt).toISOString()
        : null;
      if (maxExp && (!current.expiresAt || maxExp > current.expiresAt)) {
        current.expiresAt = maxExp;
      }
      stationMap.set(key, current);
      rollingDelaysByStation.set(group.stationId, stationMap);
    }

    const effectiveLiveStatuses = liveStatuses.map((ls) => {
      const rawDelays = (ls.delayState as Record<string, any>) || {};
      const stationRollingDelays = rollingDelaysByStation.get(ls.stationId);
      const effectiveDelays: Record<string, any> = {};

      if (stationRollingDelays) {
        for (const [key, counts] of stationRollingDelays.entries()) {
          const meta = rawDelays[key];
          if (!meta) continue; // Cleared by resolution quorum
          effectiveDelays[key] = {
            ...meta,
            minorCount: counts.minorCount,
            mediumCount: counts.mediumCount,
            majorCount: counts.majorCount,
            expiresAt: counts.expiresAt,
          };
        }
      }

      return {
        ...ls,
        crowdState: rollingCrowdByStation.get(ls.stationId) || {},
        delayState: effectiveDelays,
      };
    });

    return this.eventMergingService.synthesizeFeed(
      allStations,
      effectiveLiveStatuses,
      now,
    );
  }

  /**
   * GET /report
   * Public read: omits userId, userLatitude, and userLongitude.
   */
  async findAll(query?: QueryReportDto) {
    const where: any = {};
    if (query?.stationId) where.stationId = query.stationId;
    if (query?.category) where.category = query.category;
    if (query?.status) where.status = query.status;

    return this.prisma.disruptionReport.findMany({
      where,
      select: {
        id: true,
        category: true,
        subCategory: true,
        subType: true,
        note: true,
        stationId: true,
        lineId: true,
        destinationStationId: true,
        isSkippedOrClosed: true,
        isLineBlocked: true,
        isResolution: true,
        status: true,
        expiresAt: true,
        createdAt: true,
        updatedAt: true,
        station: true,
      },
      orderBy: { createdAt: 'desc' },
      take: query?.limit ?? 20,
      skip: query?.offset ?? 0,
    });
  }

  /**
   * GET /report/:id
   * Public read: omits userId, userLatitude, and userLongitude.
   */
  async findById(id: string) {
    const report = await this.prisma.disruptionReport.findUnique({
      where: { id },
      select: {
        id: true,
        category: true,
        subCategory: true,
        subType: true,
        note: true,
        stationId: true,
        lineId: true,
        destinationStationId: true,
        isSkippedOrClosed: true,
        isLineBlocked: true,
        isResolution: true,
        status: true,
        expiresAt: true,
        createdAt: true,
        updatedAt: true,
        station: true,
      },
    });

    if (!report) {
      throw new NotFoundException(`Disruption report with ID "${id}" was not found`);
    }

    return report;
  }
}

export { ReportsService as DisruptionsService };
