import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { lockStationLiveStatus } from './station-live-status.lock.js';
import { NearbyStationsDto } from './dto/nearby-stations.dto.js';
import { CreateStationDto } from './dto/create-station.dto.js';
import { ResolveIssueDto } from './dto/resolve-issue.dto.js';
import {
  Station,
  ReportCategory,
  ReportSubCategory,
  ReportStatus,
  InfrastructureFaultSubType,
} from '@prisma/client';

export interface StationWithDistance extends Station {
  distanceMeters: number;
}

export interface NearbyStationsResponse {
  isWithinStationRadius: boolean;
  radiusMeters: number;
  userLocation: {
    latitude: number;
    longitude: number;
  };
  closestStation: StationWithDistance | null;
  nearbyStations: StationWithDistance[];
}

const TTL_MAP: Record<ReportCategory, number> = {
  [ReportCategory.CROWD]: 15 * 60 * 1000,
  [ReportCategory.DELAY]: 45 * 60 * 1000,
  [ReportCategory.FACILITY]: 2 * 60 * 60 * 1000, // Per-user anti-spam cooldown
  [ReportCategory.DISRUPTION]: 2 * 60 * 60 * 1000,
};

const FACILITY_STATE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7-day state expiry

const VALID_FACILITIES: string[] = [
  ReportSubCategory.ESCALATOR,
  ReportSubCategory.LIFT,
  ReportSubCategory.TAP_IN_OUT_GATE,
  ReportSubCategory.TOILET,
];

const VALID_DISRUPTIONS: string[] = [
  ReportSubCategory.TRACK_INCIDENT,
  ReportSubCategory.INFRASTRUCTURE_FAULT,
  ReportSubCategory.FLOOD_WEATHER,
  ReportSubCategory.FIRE_HAZARD,
  ReportSubCategory.PUBLIC_SECURITY,
  ReportSubCategory.OTHERS,
  ...Object.values(InfrastructureFaultSubType).map(
    (subType) => `${ReportSubCategory.INFRASTRUCTURE_FAULT}:${subType}`,
  ),
];

function isFacilityActive(entry: any, now: Date): boolean {
  if (!entry) return false;
  if (entry.expiresAt) {
    return new Date(entry.expiresAt) > now;
  }
  if (entry.lastReportedAt) {
    return (
      now.getTime() - new Date(entry.lastReportedAt).getTime() <=
      FACILITY_STATE_TTL_MS
    );
  }
  return false;
}

@Injectable()
export class StationsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Calculates the great-circle distance between two coordinates in meters
   * using the Haversine formula.
   */
  calculateHaversineDistanceMeters(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number,
  ): number {
    const R = 6371000; // Earth radius in meters
    const toRad = (deg: number) => (deg * Math.PI) / 180;

    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const rLat1 = toRad(lat1);
    const rLat2 = toRad(lat2);

    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return Math.round(R * c * 10) / 10;
  }

  async findNearby(dto: NearbyStationsDto): Promise<NearbyStationsResponse> {
    const radius = dto.radius ?? 500;
    const stations = await this.prisma.station.findMany({
      orderBy: { name: 'asc' },
    });

    const stationsWithDistance: StationWithDistance[] = stations.map((station) => {
      const distanceMeters = this.calculateHaversineDistanceMeters(
        dto.latitude,
        dto.longitude,
        station.latitude,
        station.longitude,
      );
      return {
        ...station,
        distanceMeters,
      };
    });

    // Sort by closest distance first
    stationsWithDistance.sort((a, b) => a.distanceMeters - b.distanceMeters);

    const closestStation = stationsWithDistance.length > 0 ? stationsWithDistance[0] : null;
    const nearbyStations = stationsWithDistance.filter(
      (station) => station.distanceMeters <= radius,
    );

    return {
      isWithinStationRadius: nearbyStations.length > 0,
      radiusMeters: radius,
      userLocation: {
        latitude: dto.latitude,
        longitude: dto.longitude,
      },
      closestStation,
      nearbyStations,
    };
  }

  async findAll(): Promise<Station[]> {
    return this.prisma.station.findMany({
      orderBy: { name: 'asc' },
    });
  }

  async findOne(id: string): Promise<Station> {
    const station = await this.prisma.station.findUnique({
      where: { id },
    });

    if (!station) {
      throw new NotFoundException(`Station with ID "${id}" was not found`);
    }

    return station;
  }

  async findReports(stationId: string) {
    await this.findOne(stationId);
    return this.prisma.disruptionReport.findMany({
      where: { stationId },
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
        station: {
          select: {
            id: true,
            name: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async create(dto: CreateStationDto): Promise<Station> {
    return this.prisma.station.create({
      data: {
        name: dto.name,
        isTransitHub: dto.isTransitHub ?? false,
        supportedTypes: dto.supportedTypes,
        lineNames: dto.lineNames,
        latitude: dto.latitude,
        longitude: dto.longitude,
      },
    });
  }

  /**
   * GET /stations/:id
   * Clean O(1) Read Endpoint with rolling-window CROWD vote expiry:
   * 1. Fetches Station (including validDestinations) + StationLiveStatus.
   * 2. Aggregates active CROWD votes directly from DisruptionReport where expiresAt > now
   *    so individual votes expire independently on a sliding window.
   * 3. Filters out expired delayState, facilityState (7d), and disruptionState (2h).
   * 4. Standardizes topNotes: string[] across all active states.
   */
  async getStationStatus(stationId: string) {
    const now = new Date();
    const [station, activeCrowdGroups, activeDelayGroups] = await Promise.all([
      this.prisma.station.findUnique({
        where: { id: stationId },
        include: {
          liveStatus: true,
        },
      }),
      this.prisma.disruptionReport.groupBy({
        by: ['subCategory'],
        where: {
          stationId,
          category: ReportCategory.CROWD,
          status: ReportStatus.ACTIVE,
          isResolution: false,
          expiresAt: { gt: now },
        },
        _count: { _all: true },
        _max: { updatedAt: true },
      }),
      this.prisma.disruptionReport.groupBy({
        by: ['lineId', 'destinationStationId', 'subCategory'],
        where: {
          stationId,
          category: ReportCategory.DELAY,
          status: ReportStatus.ACTIVE,
          isResolution: false,
          expiresAt: { gt: now },
        },
        _count: { _all: true },
        _max: { expiresAt: true },
      }),
    ]);

    if (!station) {
      throw new NotFoundException(`Station with ID "${stationId}" was not found`);
    }

    // 1. Delays computed on a per-report rolling window (expiresAt > now)
    //    while keeping metadata (topNotes, resolvedCount) from StationLiveStatus
    const rawDelays = (station.liveStatus?.delayState as Record<string, any>) || {};
    const rollingDelays = new Map<
      string,
      {
        minorCount: number;
        mediumCount: number;
        majorCount: number;
        expiresAt: string | null;
      }
    >();

    for (const group of activeDelayGroups) {
      if (!group.lineId || !group.destinationStationId) continue;
      const key = `${group.lineId}:${group.destinationStationId}`;
      const current = rollingDelays.get(key) || {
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
      rollingDelays.set(key, current);
    }

    const delays: Record<string, any> = {};
    for (const [key, counts] of rollingDelays.entries()) {
      const val = rawDelays[key];
      if (!val) continue; // Already cleared by resolution quorum
      const topNotes = Array.isArray(val.topNotes)
        ? val.topNotes
        : val.topNote
          ? [val.topNote]
          : [];
      delays[key] = {
        ...val,
        minorCount: counts.minorCount,
        mediumCount: counts.mediumCount,
        majorCount: counts.majorCount,
        expiresAt: counts.expiresAt,
        topNotes,
      };
    }

    // 2. Disruptions filter: expiresAt > now with standardized topNotes
    const rawDisruptions = (station.liveStatus?.disruptionState as Record<string, any>) || {};
    const disruptions: Record<string, any> = {};
    for (const [key, val] of Object.entries(rawDisruptions)) {
      if (val?.expiresAt && new Date(val.expiresAt) > now) {
        const topNotes = Array.isArray(val.topNotes)
          ? val.topNotes
          : val.topNote
            ? [val.topNote]
            : [];
        disruptions[key] = {
          ...val,
          topNotes,
        };
      }
    }

    // 3. Facilities filter: active within 7d TTL with standardized topNotes
    const rawFacilities = (station.liveStatus?.facilityState as Record<string, any>) || {};
    const facilities: Record<string, any> = {};
    for (const [key, val] of Object.entries(rawFacilities)) {
      if (isFacilityActive(val, now)) {
        const topNotes = Array.isArray(val.topNotes)
          ? val.topNotes
          : val.topNote
            ? [val.topNote]
            : [];
        facilities[key] = {
          ...val,
          topNotes,
        };
      }
    }

    // 4. Crowd computation using per-vote rolling window (expiresAt > now)
    const rawCrowd = (station.liveStatus?.crowdState as Record<string, any>) || {};

    let low = 0;
    let medium = 0;
    let high = 0;
    let veryHigh = 0;
    let latestActiveVoteAt: Date | null = null;

    for (const group of activeCrowdGroups) {
      const count = group._count._all;
      if (group.subCategory === ReportSubCategory.LOW) low += count;
      else if (group.subCategory === ReportSubCategory.NORMAL) medium += count;
      else if (group.subCategory === ReportSubCategory.HIGH) high += count;
      else if (group.subCategory === ReportSubCategory.VERY_HIGH) veryHigh += count;

      const maxDate = group._max?.updatedAt ? new Date(group._max.updatedAt) : null;
      if (maxDate && (!latestActiveVoteAt || maxDate > latestActiveVoteAt)) {
        latestActiveVoteAt = maxDate;
      }
    }

    const totalVotes = low + medium + high + veryHigh;
    const isCrowdOverflow = totalVotes > 0 && (high + veryHigh) / totalVotes >= 0.8;

    let currentCrowdLevel: ReportSubCategory = ReportSubCategory.NORMAL;
    if (totalVotes > 0) {
      if (veryHigh > 0 && veryHigh >= high && veryHigh >= medium && veryHigh >= low) {
        currentCrowdLevel = ReportSubCategory.VERY_HIGH;
      } else if (high > medium && high > low) {
        currentCrowdLevel = ReportSubCategory.HIGH;
      } else if (low > medium && low > high) {
        currentCrowdLevel = ReportSubCategory.LOW;
      } else {
        currentCrowdLevel = ReportSubCategory.NORMAL;
      }

      if (isCrowdOverflow) {
        currentCrowdLevel = ReportSubCategory.VERY_HIGH;
      }
    }

    const crowd = {
      currentCrowdLevel,
      isCrowdOverflow,
      breakdown: {
        low,
        medium,
        high,
        very_high: veryHigh,
      },
      totalVotes,
      updatedAt: latestActiveVoteAt
        ? latestActiveVoteAt.toISOString()
        : (rawCrowd.updatedAt ?? null),
    };

    return {
      station: {
        id: station.id,
        name: station.name,
        isTransitHub: station.isTransitHub,
        supportedTypes: station.supportedTypes,
        lineNames: station.lineNames,
        latitude: station.latitude,
        longitude: station.longitude,
        validDestinations: station.validDestinations,
        createdAt: station.createdAt,
        updatedAt: station.updatedAt,
      },
      crowd,
      delays,
      facilities,
      disruptions,
    };
  }

  /**
   * POST /stations/:id/resolve
   * Symmetric Resolution Endpoint:
   * Returns 400 for invalid category / targetKey format or outside 500m geofence.
   * Returns 404 if station or target issue is not currently active.
   * Enforces 1 resolution per userId per target window and requires 3-user quorum to clear.
   */
  async resolveStationIssue(stationId: string, userId: string, dto: ResolveIssueDto) {
    const station = await this.findOne(stationId);

    const MAX_GEOFENCE_METERS = 500;
    const RESOLUTION_QUORUM = 3;

    // 0. 500m Haversine Geofence Check
    const distanceMeters = this.calculateHaversineDistanceMeters(
      dto.userLatitude,
      dto.userLongitude,
      station.latitude,
      station.longitude,
    );
    if (distanceMeters > MAX_GEOFENCE_METERS) {
      throw new BadRequestException(
        `You are outside the required 500m radius of station "${station.name}" (${distanceMeters}m away). Issues can only be resolved within station radius.`,
      );
    }

    // 1. CROWD cannot be manually resolved
    if (dto.category === ReportCategory.CROWD) {
      throw new BadRequestException(
        'CROWD reports cannot be resolved manually; they update automatically via commuter voting.',
      );
    }

    // 2. Validate targetKey format for FACILITY and DISRUPTION
    if (dto.category === ReportCategory.FACILITY) {
      if (!VALID_FACILITIES.includes(dto.targetKey)) {
        throw new BadRequestException(
          `Invalid targetKey "${dto.targetKey}" for FACILITY. Valid options: ${VALID_FACILITIES.join(', ')}`,
        );
      }
    } else if (dto.category === ReportCategory.DISRUPTION) {
      if (!VALID_DISRUPTIONS.includes(dto.targetKey)) {
        throw new BadRequestException(
          `Invalid targetKey "${dto.targetKey}" for DISRUPTION. Valid options: ${VALID_DISRUPTIONS.join(', ')}`,
        );
      }
    }

    const now = new Date();
    const cooldownMs = TTL_MAP[dto.category] || 2 * 60 * 60 * 1000;
    const stateTtlMs =
      dto.category === ReportCategory.FACILITY
        ? FACILITY_STATE_TTL_MS
        : cooldownMs;
    const windowStart = new Date(now.getTime() - cooldownMs);
    const expiresAt = new Date(now.getTime() + stateTtlMs);

    return this.prisma.$transaction(async (tx) => {
      // 3. Lock and verify target issue is ACTUALLY active inside the transaction
      const liveStatus = await lockStationLiveStatus(tx, stationId, false);

      if (!liveStatus) {
        throw new NotFoundException(
          `No active disruption records found for station "${station.name}".`,
        );
      }

      const delayState = (liveStatus.delayState as Record<string, any>) || {};
      const facilityState = (liveStatus.facilityState as Record<string, any>) || {};
      const disruptionState = (liveStatus.disruptionState as Record<string, any>) || {};

      let targetEntry: any = null;
      if (dto.category === ReportCategory.DELAY) {
        targetEntry = delayState[dto.targetKey];
        if (!targetEntry || (targetEntry.expiresAt && new Date(targetEntry.expiresAt) <= now)) {
          throw new NotFoundException(
            `No active delay issue found for key "${dto.targetKey}" at station "${station.name}".`,
          );
        }
      } else if (dto.category === ReportCategory.FACILITY) {
        targetEntry = facilityState[dto.targetKey];
        if (!isFacilityActive(targetEntry, now)) {
          throw new NotFoundException(
            `No active facility issue found for "${dto.targetKey}" at station "${station.name}".`,
          );
        }
      } else if (dto.category === ReportCategory.DISRUPTION) {
        targetEntry = disruptionState[dto.targetKey];
        if (!targetEntry || (targetEntry.expiresAt && new Date(targetEntry.expiresAt) <= now)) {
          throw new NotFoundException(
            `No active disruption found for "${dto.targetKey}" at station "${station.name}".`,
          );
        }
      }

      // 4. Idempotency check: 1 resolution per userId per target window
      const resolutionWhere: any = {
        userId,
        stationId,
        category: dto.category,
        isResolution: true,
        createdAt: { gte: windowStart },
      };

      if (dto.category === ReportCategory.DELAY) {
        const parts = dto.targetKey.split(':');
        const parsedLineId = parts[0] && parts[0] !== 'ALL' ? parts[0] : null;
        const parsedDestId = parts[1] && parts[1] !== 'ALL' ? parts[1] : null;
        if (parsedLineId) resolutionWhere.lineId = parsedLineId;
        if (parsedDestId) resolutionWhere.destinationStationId = parsedDestId;
      } else if (
        dto.category === ReportCategory.DISRUPTION &&
        dto.targetKey.startsWith(`${ReportSubCategory.INFRASTRUCTURE_FAULT}:`)
      ) {
        const [, parsedSubType] = dto.targetKey.split(':');
        resolutionWhere.subCategory = ReportSubCategory.INFRASTRUCTURE_FAULT;
        resolutionWhere.subType = parsedSubType as InfrastructureFaultSubType;
      } else {
        resolutionWhere.subCategory = dto.targetKey as ReportSubCategory;
      }

      const existingResolution = await tx.disruptionReport.findFirst({
        where: resolutionWhere,
      });

      if (existingResolution) {
        return {
          status: 'ALREADY_RESOLVED',
          message: 'You have already submitted a resolution for this issue.',
        };
      }

      // 5. Audit log resolution
      let lineId: string | null = null;
      let destinationStationId: string | null = null;
      let subType: InfrastructureFaultSubType | null = null;
      let subCategory: ReportSubCategory = ReportSubCategory.NORMAL;

      if (dto.category === ReportCategory.DELAY) {
        const parts = dto.targetKey.split(':');
        lineId = parts[0] && parts[0] !== 'ALL' ? parts[0] : null;
        destinationStationId = parts[1] && parts[1] !== 'ALL' ? parts[1] : null;
        subCategory = ReportSubCategory.MINOR;
      } else if (
        dto.category === ReportCategory.DISRUPTION &&
        dto.targetKey.startsWith(`${ReportSubCategory.INFRASTRUCTURE_FAULT}:`)
      ) {
        const [, parsedSubType] = dto.targetKey.split(':');
        subCategory = ReportSubCategory.INFRASTRUCTURE_FAULT;
        subType = parsedSubType as InfrastructureFaultSubType;
      } else {
        subCategory = dto.targetKey as ReportSubCategory;
      }

      await tx.disruptionReport.create({
        data: {
          userId,
          stationId,
          category: dto.category,
          subCategory,
          subType,
          note: dto.note?.trim() || null,
          lineId,
          destinationStationId,
          userLatitude: dto.userLatitude,
          userLongitude: dto.userLongitude,
          isResolution: true,
          status: ReportStatus.RESOLVED,
          expiresAt,
        },
      });

      // 6. Update materialized StationLiveStatus (strict 3-vote quorum to clear)
      let cleared = false;

      if (dto.category === ReportCategory.DELAY) {
        const entry = delayState[dto.targetKey];
        if (entry) {
          entry.resolvedCount = (Number(entry.resolvedCount) || 0) + 1;

          if (entry.resolvedCount >= RESOLUTION_QUORUM) {
            delete delayState[dto.targetKey];
            cleared = true;
          } else {
            delayState[dto.targetKey] = entry;
          }
        }
      } else if (dto.category === ReportCategory.FACILITY) {
        const entry = facilityState[dto.targetKey];
        if (entry) {
          entry.resolvedCount = (Number(entry.resolvedCount) || 0) + 1;

          if (entry.resolvedCount >= RESOLUTION_QUORUM) {
            delete facilityState[dto.targetKey];
            cleared = true;
          } else {
            facilityState[dto.targetKey] = entry;
          }
        }
      } else if (dto.category === ReportCategory.DISRUPTION) {
        const entry = disruptionState[dto.targetKey];
        if (entry) {
          entry.resolvedCount = (Number(entry.resolvedCount) || 0) + 1;

          if (entry.resolvedCount >= RESOLUTION_QUORUM) {
            delete disruptionState[dto.targetKey];
            cleared = true;
          } else {
            disruptionState[dto.targetKey] = entry;
          }
        }
      }

      // Prune expired JSON keys on write to prevent unbounded state bloat
      const nowMs = now.getTime();
      for (const [state, fallbackTtl] of [
        [delayState, undefined],
        [facilityState, FACILITY_STATE_TTL_MS],
        [disruptionState, undefined],
      ] as Array<[Record<string, any>, number | undefined]>) {
        for (const [key, entry] of Object.entries(state)) {
          if (!entry || typeof entry !== 'object') {
            delete state[key];
          } else if (entry.expiresAt) {
            const expiresMs = new Date(entry.expiresAt).getTime();
            if (!Number.isNaN(expiresMs) && expiresMs <= nowMs) {
              delete state[key];
            }
          } else if (fallbackTtl && entry.lastReportedAt) {
            const reportedMs = new Date(entry.lastReportedAt).getTime();
            if (!Number.isNaN(reportedMs) && nowMs - reportedMs > fallbackTtl) {
              delete state[key];
            }
          }
        }
      }

      await tx.stationLiveStatus.update({
        where: { stationId },
        data: {
          delayState,
          facilityState,
          disruptionState,
        },
      });

      // 7. Reward user points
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
        action: cleared ? 'CLEARED' : 'VOTED_NORMAL',
        cleared,
        targetKey: dto.targetKey,
      };
    });
  }
}
