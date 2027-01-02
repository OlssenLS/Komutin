import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ReportCategory, ReportStatus, ReportSubCategory } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ReportsService, MergedFeedCard } from '../reports/reports.service.js';
import { TopologyGraph } from '../stations/transit-graph.js';
import { TopologyGraphService } from '../stations/topology-graph.service.js';
import {
  TRANSIT_TRACKS,
  getCanonicalTrackLine,
} from '../stations/transit-tracks.js';
import { isFacilityActive } from '../stations/station-live-status.utils.js';
import { CreateSavedRouteDto } from './dto/create-saved-route.dto.js';
import { UpdateSavedRouteDto } from './dto/update-saved-route.dto.js';

export const DEFAULT_HOP_MINUTES = 3;
export const SAME_NODE_TRANSFER_PENALTY = 5;
export const CROSS_OPERATOR_TRANSFER_PENALTY = 5;
export const WALK_SPEED_METERS_PER_MIN = 80;
export const CLOSED_STATION_PENALTY = 1000;
export const LINE_BLOCKED_PENALTY = 120;

export type RouteStopRole = 'ORIGIN' | 'TRANSFER' | 'DESTINATION';

export interface RouteCrowdAdvisory {
  stationId: string;
  stationName: string;
  stopRole: RouteStopRole;
  crowdLevel: 'HIGH' | 'VERY_HIGH';
  isCrowdOverflow: boolean;
  totalVotes: number;
  breakdown: {
    low: number;
    medium: number;
    high: number;
    very_high: number;
  };
  updatedAt: string | null;
}

export interface PersonalizedCrowdAdvisory extends RouteCrowdAdvisory {
  stopRoles: RouteStopRole[];
  matchedRouteIds: string[];
  matchedRouteLabels: string[];
}

export interface RouteFacilityAdvisory {
  stationId: string;
  stationName: string;
  stopRole: RouteStopRole;
  subCategory: string;
  status: 'BROKEN';
  reportCount: number;
  resolvedCount: number;
  topNote: string | null;
  topNotes: string[];
  lastReportedAt: string | null;
  expiresAt: string | null;
}

export interface PersonalizedFacilityAdvisory extends RouteFacilityAdvisory {
  stopRoles: RouteStopRole[];
  matchedRouteIds: string[];
  matchedRouteLabels: string[];
}

function computeRouteKeyStops(
  graph: TopologyGraph,
  originStationId: string,
  destinationStationId: string,
): Array<{ stationId: string; stationName: string; stopRole: RouteStopRole }> {
  const result: Array<{
    stationId: string;
    stationName: string;
    stopRole: RouteStopRole;
  }> = [];
  const seen = new Set<string>();
  const pushStop = (
    stationId: string,
    stationName: string,
    stopRole: RouteStopRole,
  ) => {
    if (seen.has(stationId)) return;
    seen.add(stationId);
    result.push({ stationId, stationName, stopRole });
  };

  try {
    const computed = computeRouteFromGraph(
      graph,
      originStationId,
      destinationStationId,
    );
    const segs = computed.segments;
    if (!segs.length) return result;

    pushStop(segs[0].stationId, segs[0].stationName, 'ORIGIN');

    for (let i = 1; i < segs.length; i++) {
      const prevSeg = segs[i - 1];
      const currSeg = segs[i];
      if (currSeg.edgeType === 'TRANSFER_WALK') {
        pushStop(prevSeg.stationId, prevSeg.stationName, 'TRANSFER');
        if (i < segs.length - 1) {
          pushStop(currSeg.stationId, currSeg.stationName, 'TRANSFER');
        }
      } else if (
        prevSeg.edgeType === 'LINE' &&
        currSeg.edgeType === 'LINE' &&
        prevSeg.lineName &&
        currSeg.lineName &&
        prevSeg.lineName !== currSeg.lineName
      ) {
        pushStop(prevSeg.stationId, prevSeg.stationName, 'TRANSFER');
      }
    }

    const last = segs[segs.length - 1];
    pushStop(last.stationId, last.stationName, 'DESTINATION');
  } catch {
    const origin = graph.stationById.get(originStationId);
    const dest = graph.stationById.get(destinationStationId);
    if (origin) pushStop(origin.id, origin.name, 'ORIGIN');
    if (dest) pushStop(dest.id, dest.name, 'DESTINATION');
  }

  return result;
}

export type DelaySeverity = 'MINOR' | 'MEDIUM' | 'MAJOR';

export const DELAY_PENALTY_MINUTES: Record<DelaySeverity, number> = {
  MINOR: 3, // < 5 minutes
  MEDIUM: 10, // 5 - 15 minutes
  MAJOR: 15, // > 15 minutes
};

const DELAY_SEVERITY_RANK: Record<DelaySeverity, number> = {
  MINOR: 1,
  MEDIUM: 2,
  MAJOR: 3,
};

export interface ActiveLineDelay {
  stationId: string;
  stationName: string;
  lineName: string;
  destinationStationId: string;
  destinationStationName: string;
  severity: DelaySeverity;
  reportCount: number;
}

export interface AppliedDelay {
  lineName: string;
  severity: DelaySeverity;
  penaltyMinutes: number;
  reportStationId: string;
  reportStationName: string;
  destinationStationId: string;
  destinationStationName: string;
  reportCount: number;
  directionMatched: boolean;
}

export interface RouteSegment {
  stationId: string;
  stationName: string;
  lineName: string | null;
  edgeType: 'START' | 'LINE' | 'TRANSFER_WALK';
  minutes: number;
  delayMinutes?: number;
  distanceMeters?: number;
}

export interface ComputedRouteResult {
  originStationId: string;
  destinationStationId: string;
  baseMinutes: number;
  delayMinutes: number;
  estimatedMinutes: number;
  totalCost: number;
  transferCount: number;
  computedStationIds: string[];
  computedLineIds: string[];
  segments: RouteSegment[];
  appliedDelays: AppliedDelay[];
  usedClosedStationIds: string[];
  usedBlockedStationIds: string[];
}

interface DijkstraState {
  key: string;
  stationId: string;
  currentLine: string | null;
  legDelayMinutes: number;
  cost: number;
  minutes: number;
  delayMinutes: number;
  transfers: number;
}

function getTrackStationIds(
  graph: TopologyGraph,
  stationNames: string[],
): (string | null)[] {
  return stationNames.map(
    (name) => graph.stationByName.get(name.trim().toLowerCase())?.id ?? null,
  );
}

/**
 * Checks whether a directed hop (fromStationId -> toStationId) on canonical `lineName`
 * travels in the same direction as a DELAY reported at `fromStationId` toward `destStationId`.
 *
 * - Handles loops (e.g. Cikarang Line where Jatinegara appears twice) by checking every
 *   matching adjacent occurrence on the track.
 * - Handles branches sharing a canonical line (e.g. Bogor Line + Bogor Line (Nambo)) by
 *   resolving the branch junction station when `destStationId` sits on a sibling track.
 * - Falls back to true only if `destStationId` cannot be positioned on any track for that line.
 */
export function matchDelayDirection(
  graph: TopologyGraph,
  lineName: string,
  fromStationId: string,
  toStationId: string,
  destStationId: string,
): { matched: boolean; resolved: boolean } {
  const canonicalTracks = TRANSIT_TRACKS.filter(
    (t) => getCanonicalTrackLine(t) === lineName,
  );
  if (!canonicalTracks.length) {
    return { matched: true, resolved: false };
  }

  let sawHopOnTrack = false;
  let resolvedDest = false;

  for (const track of canonicalTracks) {
    const ids = getTrackStationIds(graph, track.stationNames);

    // Find all occurrences of the directed hop (fromStationId -> toStationId) on this track
    const hopOccurrences: Array<{ fromIdx: number; stepDir: 1 | -1 }> = [];
    for (let i = 0; i < ids.length - 1; i++) {
      if (ids[i] === fromStationId && ids[i + 1] === toStationId) {
        hopOccurrences.push({ fromIdx: i, stepDir: 1 });
      } else if (ids[i] === toStationId && ids[i + 1] === fromStationId) {
        hopOccurrences.push({ fromIdx: i + 1, stepDir: -1 });
      }
    }
    if (!hopOccurrences.length) continue;
    sawHopOnTrack = true;

    // Collect candidate destination indices on this track
    const destIndices: number[] = [];
    ids.forEach((id, idx) => {
      if (id === destStationId) destIndices.push(idx);
    });

    // If destination lives on a sibling branch track of the same canonical line
    // (e.g. Nambo on Bogor Line (Nambo)), locate the shared junction on this track.
    if (!destIndices.length) {
      for (const sibling of canonicalTracks) {
        if (sibling === track) continue;
        const siblingIds = getTrackStationIds(graph, sibling.stationNames);
        if (!siblingIds.includes(destStationId)) continue;
        const siblingSet = new Set(siblingIds.filter((id): id is string => Boolean(id)));
        ids.forEach((id, idx) => {
          if (id && siblingSet.has(id)) destIndices.push(idx);
        });
      }
    }

    if (!destIndices.length) continue;
    resolvedDest = true;

    for (const { fromIdx, stepDir } of hopOccurrences) {
      // Pick the nearest occurrence of the destination relative to fromIdx
      // (important on loops where the same terminus can appear at both ends).
      let nearestDestIdx = destIndices[0];
      let minDist = Math.abs(destIndices[0] - fromIdx);
      for (let k = 1; k < destIndices.length; k++) {
        const d = Math.abs(destIndices[k] - fromIdx);
        if (d < minDist) {
          minDist = d;
          nearestDestIdx = destIndices[k];
        }
      }
      if (nearestDestIdx === fromIdx) continue;
      const delayDir = nearestDestIdx > fromIdx ? 1 : -1;
      if (delayDir === stepDir) {
        return { matched: true, resolved: true };
      }
    }
  }

  if (!sawHopOnTrack || !resolvedDest) {
    return { matched: true, resolved: false };
  }
  return { matched: false, resolved: true };
}

function findWorstMatchingDelay(
  graph: TopologyGraph,
  delaysByStationLine: Map<string, ActiveLineDelay[]>,
  fromStationId: string,
  toStationId: string,
  lineName: string,
): { delay: ActiveLineDelay; directionMatched: boolean } | null {
  const candidates = delaysByStationLine.get(`${fromStationId}::${lineName}`);
  if (!candidates?.length) return null;

  let best: { delay: ActiveLineDelay; directionMatched: boolean } | null = null;
  for (const candidate of candidates) {
    const dir = matchDelayDirection(
      graph,
      lineName,
      fromStationId,
      toStationId,
      candidate.destinationStationId,
    );
    if (!dir.matched) continue;

    if (
      !best ||
      DELAY_SEVERITY_RANK[candidate.severity] >
        DELAY_SEVERITY_RANK[best.delay.severity]
    ) {
      best = { delay: candidate, directionMatched: dir.resolved };
    }
  }
  return best;
}

/**
 * Pure weighted Dijkstra over (stationId, currentLine, legDelayMinutes) states.
 * - Charges edge.segmentMinutes (falling back to DEFAULT_HOP_MINUTES) per LINE hop.
 * - Charges SAME_NODE_TRANSFER_PENALTY when switching lines at the same station
 *   (0 penalty when staying on a shared physical trunk segment).
 * - Charges walking minutes + CROSS_OPERATOR_TRANSFER_PENALTY on TRANSFER_WALK edges
 *   (and clears currentLine so boarding the target operator incurs no double penalty).
 * - Charges active DELAY penalties once per line leg using the worst matching
 *   severity along that leg's direction (MINOR: +3m, MEDIUM: +10m, MAJOR: +15m).
 * - Heavily penalizes active STATION_CLOSED / LINE_BLOCKED intermediate stations so
 *   routes automatically detour whenever an alternate path exists.
 */
export function computeRouteFromGraph(
  graph: TopologyGraph,
  originStationId: string,
  destinationStationId: string,
  closedStationIds: Set<string> = new Set(),
  blockedStationIds: Set<string> = new Set(),
  blockedStationLines: Map<string, Set<string>> = new Map(),
  activeDelays: ActiveLineDelay[] = [],
): ComputedRouteResult {
  const origin = graph.stationById.get(originStationId);
  const destination = graph.stationById.get(destinationStationId);

  if (!origin) {
    throw new NotFoundException(`Origin station "${originStationId}" was not found`);
  }
  if (!destination) {
    throw new NotFoundException(
      `Destination station "${destinationStationId}" was not found`,
    );
  }

  if (originStationId === destinationStationId) {
    return {
      originStationId,
      destinationStationId,
      baseMinutes: 0,
      delayMinutes: 0,
      estimatedMinutes: 0,
      totalCost: 0,
      transferCount: 0,
      computedStationIds: [originStationId],
      computedLineIds: [],
      segments: [
        {
          stationId: origin.id,
          stationName: origin.name,
          lineName: null,
          edgeType: 'START',
          minutes: 0,
        },
      ],
      appliedDelays: [],
      usedClosedStationIds: [],
      usedBlockedStationIds: [],
    };
  }

  const delaysByStationLine = new Map<string, ActiveLineDelay[]>();
  for (const delay of activeDelays) {
    const key = `${delay.stationId}::${delay.lineName}`;
    if (!delaysByStationLine.has(key)) {
      delaysByStationLine.set(key, []);
    }
    delaysByStationLine.get(key)!.push(delay);
  }

  const startKey = `${originStationId}::START::0`;
  const dist = new Map<string, number>([[startKey, 0]]);
  const visited = new Set<string>();
  const prev = new Map<
    string,
    {
      fromKey: string;
      segment: RouteSegment;
      transfers: number;
      minutes: number;
      delayMinutes: number;
      blockedStationId?: string;
    }
  >();

  const queue: DijkstraState[] = [
    {
      key: startKey,
      stationId: originStationId,
      currentLine: null,
      legDelayMinutes: 0,
      cost: 0,
      minutes: 0,
      delayMinutes: 0,
      transfers: 0,
    },
  ];

  let goalKey: string | null = null;
  let goalState: DijkstraState | null = null;

  while (queue.length > 0) {
    // Small graph (~127 stations): linear min-pop is fast and dependency-free
    let minIdx = 0;
    for (let i = 1; i < queue.length; i++) {
      if (queue[i].cost < queue[minIdx].cost) {
        minIdx = i;
      }
    }
    const curr = queue.splice(minIdx, 1)[0];
    if (visited.has(curr.key)) continue;
    visited.add(curr.key);

    if (curr.stationId === destinationStationId) {
      goalKey = curr.key;
      goalState = curr;
      break;
    }

    const edges = graph.adjacency.get(curr.stationId) || [];
    for (const edge of edges) {
      const nextStationId = edge.targetId;
      const isEndpoint =
        nextStationId === originStationId || nextStationId === destinationStationId;

      let stepMinutes = 0;
      let stepPenalty = 0;
      let transferInc = 0;
      let nextLine: string | null = null;
      let nextLegDelayMinutes = 0;
      let delayDelta = 0;

      if (edge.edgeType === 'TRANSFER_WALK') {
        const walkMinutes = Math.max(
          2,
          Math.ceil((edge.distanceMeters ?? 250) / WALK_SPEED_METERS_PER_MIN),
        );
        stepMinutes = walkMinutes + CROSS_OPERATOR_TRANSFER_PENALTY;
        transferInc = 1;
        // Reset line & leg delay so boarding the destination line starts a fresh leg
        nextLine = null;
        nextLegDelayMinutes = 0;
      } else {
        const edgeLine = edge.lineName ?? 'UNKNOWN';
        const sharedLines = graph.sharedSegmentLines.get(
          `${curr.stationId}->${nextStationId}`,
        );
        const staysOnSharedTrunk =
          Boolean(edge.isSharedTrackSegment) &&
          Boolean(curr.currentLine) &&
          Boolean(sharedLines?.has(curr.currentLine!));

        const isNewLeg = !staysOnSharedTrunk && curr.currentLine !== edgeLine;
        if (staysOnSharedTrunk) {
          nextLine = curr.currentLine;
        } else {
          nextLine = edgeLine;
          if (curr.currentLine && curr.currentLine !== edgeLine) {
            stepMinutes += SAME_NODE_TRANSFER_PENALTY;
            transferInc = 1;
          }
        }
        stepMinutes += edge.segmentMinutes ?? DEFAULT_HOP_MINUTES;

        // One-time-per-leg directional DELAY penalty (charges worst severity delta)
        const matchedDelay = findWorstMatchingDelay(
          graph,
          delaysByStationLine,
          curr.stationId,
          nextStationId,
          edgeLine,
        );
        const edgeDelayMinutes = matchedDelay
          ? DELAY_PENALTY_MINUTES[matchedDelay.delay.severity]
          : 0;
        const prevLegDelay = isNewLeg ? 0 : curr.legDelayMinutes;
        nextLegDelayMinutes = Math.max(prevLegDelay, edgeDelayMinutes);
        delayDelta = nextLegDelayMinutes - prevLegDelay;
        stepMinutes += delayDelta;
      }

      // Disruption avoidance penalties on intermediate stations (line-scoped when available)
      let blockedStationId: string | undefined;
      const edgeLineForBlockCheck =
        edge.edgeType === 'LINE' ? (edge.lineName ?? 'UNKNOWN') : null;
      const enteredClosed = !isEndpoint && closedStationIds.has(nextStationId);
      const enteredBlocked =
        !isEndpoint &&
        (blockedStationIds.has(nextStationId) ||
          (edgeLineForBlockCheck !== null &&
            Boolean(
              blockedStationLines.get(nextStationId)?.has(edgeLineForBlockCheck),
            )));
      const transferredOntoBlocked =
        curr.stationId !== originStationId &&
        edgeLineForBlockCheck !== null &&
        curr.currentLine !== edgeLineForBlockCheck &&
        Boolean(
          blockedStationLines.get(curr.stationId)?.has(edgeLineForBlockCheck),
        );

      if (enteredClosed) {
        stepPenalty += CLOSED_STATION_PENALTY;
      } else if (enteredBlocked) {
        stepPenalty += LINE_BLOCKED_PENALTY;
        blockedStationId = nextStationId;
      } else if (transferredOntoBlocked) {
        stepPenalty += LINE_BLOCKED_PENALTY;
        blockedStationId = curr.stationId;
      }

      const nextCost = curr.cost + stepMinutes + stepPenalty;
      const nextMinutes = curr.minutes + stepMinutes;
      const nextDelayMinutes = curr.delayMinutes + delayDelta;
      const nextTransfers = curr.transfers + transferInc;
      const nextKey = `${nextStationId}::${nextLine ?? 'WALK'}::${nextLegDelayMinutes}`;

      if (!visited.has(nextKey) && nextCost < (dist.get(nextKey) ?? Infinity)) {
        dist.set(nextKey, nextCost);
        prev.set(nextKey, {
          fromKey: curr.key,
          transfers: nextTransfers,
          minutes: nextMinutes,
          delayMinutes: nextDelayMinutes,
          blockedStationId,
          segment: {
            stationId: nextStationId,
            stationName: edge.targetName,
            lineName: edge.edgeType === 'LINE' ? nextLine : null,
            edgeType: edge.edgeType,
            minutes: stepMinutes,
            ...(delayDelta > 0 ? { delayMinutes: delayDelta } : {}),
            ...(edge.distanceMeters !== undefined
              ? { distanceMeters: edge.distanceMeters }
              : {}),
          },
        });
        queue.push({
          key: nextKey,
          stationId: nextStationId,
          currentLine: nextLine,
          legDelayMinutes: nextLegDelayMinutes,
          cost: nextCost,
          minutes: nextMinutes,
          delayMinutes: nextDelayMinutes,
          transfers: nextTransfers,
        });
      }
    }
  }

  if (!goalKey || !goalState) {
    throw new NotFoundException(
      `No transit route found between "${origin.name}" and "${destination.name}".`,
    );
  }

  // Reconstruct path
  const segmentsReversed: RouteSegment[] = [];
  const usedBlockedSet = new Set<string>();
  let cursor: string | undefined = goalKey;
  while (cursor && cursor !== startKey) {
    const link = prev.get(cursor);
    if (!link) break;
    segmentsReversed.push(link.segment);
    if (link.blockedStationId) {
      usedBlockedSet.add(link.blockedStationId);
    }
    cursor = link.fromKey;
  }

  const segments: RouteSegment[] = [
    {
      stationId: origin.id,
      stationName: origin.name,
      lineName: null,
      edgeType: 'START',
      minutes: 0,
    },
    ...segmentsReversed.reverse(),
  ];

  // Collect one AppliedDelay entry per contiguous LINE leg that incurred a delay
  const appliedDelays: AppliedDelay[] = [];
  let activeLegLine: string | null = null;
  let activeLegBest: { delay: ActiveLineDelay; directionMatched: boolean } | null = null;

  const flushLegDelay = () => {
    if (activeLegBest) {
      appliedDelays.push({
        lineName: activeLegBest.delay.lineName,
        severity: activeLegBest.delay.severity,
        penaltyMinutes: DELAY_PENALTY_MINUTES[activeLegBest.delay.severity],
        reportStationId: activeLegBest.delay.stationId,
        reportStationName: activeLegBest.delay.stationName,
        destinationStationId: activeLegBest.delay.destinationStationId,
        destinationStationName: activeLegBest.delay.destinationStationName,
        reportCount: activeLegBest.delay.reportCount,
        directionMatched: activeLegBest.directionMatched,
      });
    }
    activeLegBest = null;
  };

  for (let i = 1; i < segments.length; i++) {
    const fromSeg = segments[i - 1];
    const toSeg = segments[i];
    if (toSeg.edgeType !== 'LINE' || !toSeg.lineName) {
      flushLegDelay();
      activeLegLine = null;
      continue;
    }

    if (toSeg.lineName !== activeLegLine) {
      flushLegDelay();
      activeLegLine = toSeg.lineName;
    }

    const match = findWorstMatchingDelay(
      graph,
      delaysByStationLine,
      fromSeg.stationId,
      toSeg.stationId,
      toSeg.lineName,
    );
    if (
      match &&
      (!activeLegBest ||
        DELAY_SEVERITY_RANK[match.delay.severity] >
          DELAY_SEVERITY_RANK[activeLegBest.delay.severity])
    ) {
      activeLegBest = match;
    }
  }
  flushLegDelay();

  const computedStationIds = segments.map((s) => s.stationId);
  const computedLineIds = Array.from(
    new Set(
      segments
        .map((s) => s.lineName)
        .filter((l): l is string => Boolean(l)),
    ),
  );

  const usedClosedStationIds = computedStationIds.filter((id) =>
    closedStationIds.has(id),
  );
  const usedBlockedStationIds = Array.from(usedBlockedSet).filter(
    (id) => !closedStationIds.has(id),
  );

  return {
    originStationId,
    destinationStationId,
    baseMinutes: goalState.minutes - goalState.delayMinutes,
    delayMinutes: goalState.delayMinutes,
    estimatedMinutes: goalState.minutes,
    totalCost: goalState.cost,
    transferCount: goalState.transfers,
    computedStationIds,
    computedLineIds,
    segments,
    appliedDelays,
    usedClosedStationIds,
    usedBlockedStationIds,
  };
}

@Injectable()
export class CommuteRouteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reportsService: ReportsService,
    private readonly topologyGraphService: TopologyGraphService,
  ) {}

  /**
   * GET /routes/compute
   * Computes optimal route factoring in active STATION_CLOSED / LINE_BLOCKED disruptions
   * and directional active DELAY reports (one-time-per-leg penalty).
   */
  async computeLiveRoute(
    originStationId: string,
    destinationStationId: string,
  ): Promise<ComputedRouteResult> {
    const now = new Date();
    const [graph, feed, activeDelayGroups, liveStatuses] = await Promise.all([
      this.topologyGraphService.getGraph(),
      this.reportsService.getGlobalFeed(),
      this.prisma.disruptionReport.groupBy({
        by: ['stationId', 'lineId', 'destinationStationId', 'subCategory'],
        where: {
          category: ReportCategory.DELAY,
          status: ReportStatus.ACTIVE,
          isResolution: false,
          expiresAt: { gt: now },
        },
        _count: { _all: true },
      }),
      this.prisma.stationLiveStatus.findMany({
        select: { stationId: true, delayState: true },
      }),
    ]);

    const closedStationIds = new Set<string>();
    const blockedStationIds = new Set<string>();
    const blockedStationLines = new Map<string, Set<string>>();
    for (const card of feed) {
      const targetIds = card.epicenterStationIds || [card.stationId];
      if (card.isStationClosed || card.isSkippedOrClosed) {
        targetIds.forEach((id) => closedStationIds.add(id));
      } else if (card.isLineBlocked) {
        if (card.mergeScope !== 'STATION_WIDE' && card.affectedLines?.length) {
          for (const id of targetIds) {
            if (!blockedStationLines.has(id)) {
              blockedStationLines.set(id, new Set());
            }
            const lines = blockedStationLines.get(id)!;
            card.affectedLines.forEach((line) => lines.add(line));
          }
        } else {
          targetIds.forEach((id) => blockedStationIds.add(id));
        }
      }
    }

    const delayStateByStation = new Map<string, Record<string, any>>();
    for (const ls of liveStatuses) {
      delayStateByStation.set(
        ls.stationId,
        (ls.delayState as Record<string, any>) || {},
      );
    }

    // Aggregate active DELAY groups by station + line + destination, keeping worst severity.
    // Excludes entries cleared by resolution quorum (missing from StationLiveStatus.delayState).
    const delayBuckets = new Map<string, ActiveLineDelay>();
    for (const group of activeDelayGroups) {
      if (!group.lineId || !group.destinationStationId) continue;

      const rawDelays = delayStateByStation.get(group.stationId);
      const delayKey = `${group.lineId}:${group.destinationStationId}`;
      if (rawDelays && !rawDelays[delayKey]) continue;
      const entry = rawDelays?.[delayKey];
      if (entry?.expiresAt && new Date(entry.expiresAt) <= now) continue;

      let severity: DelaySeverity | null = null;
      if (group.subCategory === ReportSubCategory.MAJOR) {
        severity = 'MAJOR';
      } else if (group.subCategory === ReportSubCategory.MEDIUM) {
        severity = 'MEDIUM';
      } else if (group.subCategory === ReportSubCategory.MINOR) {
        severity = 'MINOR';
      }
      if (!severity) continue;

      const reportStation = graph.stationById.get(group.stationId);
      const destStation = graph.stationById.get(group.destinationStationId);
      if (!reportStation || !destStation) continue;

      const bucketKey = `${group.stationId}:${group.lineId}:${group.destinationStationId}`;
      const existing = delayBuckets.get(bucketKey);
      const count = group._count?._all ?? 0;

      if (!existing) {
        delayBuckets.set(bucketKey, {
          stationId: reportStation.id,
          stationName: reportStation.name,
          lineName: group.lineId,
          destinationStationId: destStation.id,
          destinationStationName: destStation.name,
          severity,
          reportCount: count,
        });
      } else {
        existing.reportCount += count;
        if (DELAY_SEVERITY_RANK[severity] > DELAY_SEVERITY_RANK[existing.severity]) {
          existing.severity = severity;
        }
      }
    }

    return computeRouteFromGraph(
      graph,
      originStationId,
      destinationStationId,
      closedStationIds,
      blockedStationIds,
      blockedStationLines,
      Array.from(delayBuckets.values()),
    );
  }

  /**
   * POST /routes
   * Saves a baseline commute route with pre-computed station & line IDs.
   */
  async createSavedRoute(userId: string, dto: CreateSavedRouteDto) {
    if (dto.originStationId === dto.destinationStationId) {
      throw new BadRequestException(
        'originStationId and destinationStationId must be different stations.',
      );
    }

    const graph = await this.topologyGraphService.getGraph();
    const computed = computeRouteFromGraph(
      graph,
      dto.originStationId,
      dto.destinationStationId,
    );

    return this.prisma.savedRoute.create({
      data: {
        userId,
        label: dto.label?.trim() || null,
        originStationId: dto.originStationId,
        destinationStationId: dto.destinationStationId,
        computedStationIds: computed.computedStationIds,
        computedLineIds: computed.computedLineIds,
        estimatedMinutes: computed.estimatedMinutes,
      },
      include: {
        originStation: { select: { id: true, name: true, lineNames: true } },
        destinationStation: { select: { id: true, name: true, lineNames: true } },
      },
    });
  }

  /**
   * GET /routes
   */
  async getSavedRoutes(userId: string) {
    return this.prisma.savedRoute.findMany({
      where: { userId },
      include: {
        originStation: { select: { id: true, name: true, lineNames: true } },
        destinationStation: { select: { id: true, name: true, lineNames: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * PATCH /routes/:id
   * Updates a saved route's label and/or endpoints (recomputing path only when endpoints change).
   */
  async updateSavedRoute(
    userId: string,
    routeId: string,
    dto: UpdateSavedRouteDto,
  ) {
    const existing = await this.prisma.savedRoute.findFirst({
      where: { id: routeId, userId },
    });

    if (!existing) {
      throw new NotFoundException(`Saved route with ID "${routeId}" was not found`);
    }

    const hasLabel = dto.label !== undefined;
    const hasOrigin = dto.originStationId !== undefined;
    const hasDest = dto.destinationStationId !== undefined;

    if (!hasLabel && !hasOrigin && !hasDest) {
      throw new BadRequestException(
        'Provide at least one field to update (label, originStationId, or destinationStationId).',
      );
    }

    const nextOriginId = dto.originStationId ?? existing.originStationId;
    const nextDestId = dto.destinationStationId ?? existing.destinationStationId;
    if (nextOriginId === nextDestId) {
      throw new BadRequestException(
        'originStationId and destinationStationId must be different stations.',
      );
    }

    const endpointsChanged =
      nextOriginId !== existing.originStationId ||
      nextDestId !== existing.destinationStationId;

    const data: Record<string, any> = {};
    if (hasLabel) {
      data.label = dto.label ? dto.label.trim() || null : null;
    }

    if (endpointsChanged) {
      const graph = await this.topologyGraphService.getGraph();
      const computed = computeRouteFromGraph(graph, nextOriginId, nextDestId);
      data.originStationId = nextOriginId;
      data.destinationStationId = nextDestId;
      data.computedStationIds = computed.computedStationIds;
      data.computedLineIds = computed.computedLineIds;
      data.estimatedMinutes = computed.estimatedMinutes;
    }

    return this.prisma.savedRoute.update({
      where: { id: routeId },
      data,
      include: {
        originStation: { select: { id: true, name: true, lineNames: true } },
        destinationStation: { select: { id: true, name: true, lineNames: true } },
      },
    });
  }

  /**
   * DELETE /routes/:id
   */
  async deleteSavedRoute(userId: string, routeId: string) {
    const existing = await this.prisma.savedRoute.findFirst({
      where: { id: routeId, userId },
    });

    if (!existing) {
      throw new NotFoundException(`Saved route with ID "${routeId}" was not found`);
    }

    await this.prisma.savedRoute.delete({
      where: { id: routeId },
    });

    return {
      success: true,
      id: routeId,
    };
  }

  /**
   * GET /routes/feed/personalized
   * Matches active Global Feed cards (line-scoped when applicable) plus active
   * HIGH/VERY_HIGH CROWD warnings and confirmed BROKEN FACILITY outages at the
   * commuter's key stop stations (origin, transfer hubs, and destination).
   */
  async getPersonalizedFeed(userId: string) {
    const now = new Date();
    const [routes, globalFeed, graph] = await Promise.all([
      this.getSavedRoutes(userId),
      this.reportsService.getGlobalFeed(),
      this.topologyGraphService.getGraph(),
    ]);

    // Precompute key stop stations (origin, transfer hubs, destination) per saved route
    const keyStopsByRouteId = new Map<
      string,
      Array<{ stationId: string; stationName: string; stopRole: RouteStopRole }>
    >();
    const allKeyStopIds = new Set<string>();

    for (const route of routes) {
      const stops = computeRouteKeyStops(
        graph,
        route.originStationId,
        route.destinationStationId,
      );
      keyStopsByRouteId.set(route.id, stops);
      stops.forEach((s) => allKeyStopIds.add(s.stationId));
    }

    const keyStopIdList = Array.from(allKeyStopIds);
    const [activeCrowdGroups, keyLiveStatuses] = keyStopIdList.length
      ? await Promise.all([
          this.prisma.disruptionReport.groupBy({
            by: ['stationId', 'subCategory'],
            where: {
              stationId: { in: keyStopIdList },
              category: ReportCategory.CROWD,
              status: ReportStatus.ACTIVE,
              isResolution: false,
              expiresAt: { gt: now },
            },
            _count: { _all: true },
            _max: { updatedAt: true },
          }),
          this.prisma.stationLiveStatus.findMany({
            where: { stationId: { in: keyStopIdList } },
            select: {
              stationId: true,
              crowdState: true,
              facilityState: true,
            },
          }),
        ])
      : [[], []];

    const liveStatusByStationId = new Map<
      string,
      { crowdState: Record<string, any>; facilityState: Record<string, any> }
    >();
    for (const ls of keyLiveStatuses) {
      liveStatusByStationId.set(ls.stationId, {
        crowdState: (ls.crowdState as Record<string, any>) || {},
        facilityState: (ls.facilityState as Record<string, any>) || {},
      });
    }

    // Build rolling crowd summaries per key stop station (same logic as StationsService)
    const crowdCountsByStation = new Map<
      string,
      {
        low: number;
        medium: number;
        high: number;
        very_high: number;
        updatedAt: Date | null;
      }
    >();
    for (const group of activeCrowdGroups) {
      const current = crowdCountsByStation.get(group.stationId) || {
        low: 0,
        medium: 0,
        high: 0,
        very_high: 0,
        updatedAt: null,
      };
      const count = group._count?._all ?? 0;
      if (group.subCategory === ReportSubCategory.LOW) current.low += count;
      else if (group.subCategory === ReportSubCategory.NORMAL) current.medium += count;
      else if (group.subCategory === ReportSubCategory.HIGH) current.high += count;
      else if (group.subCategory === ReportSubCategory.VERY_HIGH) current.very_high += count;

      const maxDate = group._max?.updatedAt ? new Date(group._max.updatedAt) : null;
      if (maxDate && (!current.updatedAt || maxDate > current.updatedAt)) {
        current.updatedAt = maxDate;
      }
      crowdCountsByStation.set(group.stationId, current);
    }

    const crowdAlertByStation = new Map<
      string,
      Omit<RouteCrowdAdvisory, 'stationName' | 'stopRole'>
    >();
    for (const [stationId, counts] of crowdCountsByStation.entries()) {
      const totalVotes =
        counts.low + counts.medium + counts.high + counts.very_high;
      if (totalVotes === 0) continue;

      const isCrowdOverflow = (counts.high + counts.very_high) / totalVotes >= 0.8;
      let level: ReportSubCategory = ReportSubCategory.NORMAL;
      if (
        counts.very_high > 0 &&
        counts.very_high >= counts.high &&
        counts.very_high >= counts.medium &&
        counts.very_high >= counts.low
      ) {
        level = ReportSubCategory.VERY_HIGH;
      } else if (counts.high > counts.medium && counts.high > counts.low) {
        level = ReportSubCategory.HIGH;
      } else if (counts.low > counts.medium && counts.low > counts.high) {
        level = ReportSubCategory.LOW;
      }
      if (isCrowdOverflow) {
        level = ReportSubCategory.VERY_HIGH;
      }

      if (level !== ReportSubCategory.HIGH && level !== ReportSubCategory.VERY_HIGH) {
        continue;
      }

      const rawCrowd = liveStatusByStationId.get(stationId)?.crowdState;
      crowdAlertByStation.set(stationId, {
        stationId,
        crowdLevel: level,
        isCrowdOverflow,
        totalVotes,
        breakdown: {
          low: counts.low,
          medium: counts.medium,
          high: counts.high,
          very_high: counts.very_high,
        },
        updatedAt: counts.updatedAt
          ? counts.updatedAt.toISOString()
          : (rawCrowd?.updatedAt ?? null),
      });
    }

    const matchedByCardId = new Map<
      string,
      MergedFeedCard & { matchedRouteIds: string[]; matchedRouteLabels: string[] }
    >();
    const crowdAdvisoryByStation = new Map<string, PersonalizedCrowdAdvisory>();
    const facilityAdvisoryByKey = new Map<string, PersonalizedFacilityAdvisory>();

    const routeBreakdown = routes.map((route) => {
      const stationSet = new Set(route.computedStationIds);
      const lineSet = new Set(route.computedLineIds);
      const alerts = globalFeed.filter((card) => {
        const affIds = card.affectedStationIds?.length
          ? card.affectedStationIds
          : [card.stationId];
        if (!affIds.some((id) => stationSet.has(id))) {
          return false;
        }
        const isStationWide =
          card.mergeScope === 'STATION_WIDE' ||
          card.isStationClosed ||
          card.isSkippedOrClosed ||
          !card.affectedLines?.length;
        if (isStationWide) {
          return true;
        }
        return card.affectedLines.some((line) => lineSet.has(line));
      });

      const routeLabel =
        route.label ||
        `${route.originStation.name} -> ${route.destinationStation.name}`;

      for (const alert of alerts) {
        const existing = matchedByCardId.get(alert.id);
        if (existing) {
          existing.matchedRouteIds.push(route.id);
          existing.matchedRouteLabels.push(routeLabel);
        } else {
          matchedByCardId.set(alert.id, {
            ...alert,
            matchedRouteIds: [route.id],
            matchedRouteLabels: [routeLabel],
          });
        }
      }

      const keyStops = keyStopsByRouteId.get(route.id) || [];
      const routeCrowdAdvisories: RouteCrowdAdvisory[] = [];
      const routeFacilityAdvisories: RouteFacilityAdvisory[] = [];

      for (const stop of keyStops) {
        const crowdInfo = crowdAlertByStation.get(stop.stationId);
        if (crowdInfo) {
          const advisory: RouteCrowdAdvisory = {
            ...crowdInfo,
            stationName: stop.stationName,
            stopRole: stop.stopRole,
          };
          routeCrowdAdvisories.push(advisory);

          const existingCrowd = crowdAdvisoryByStation.get(stop.stationId);
          if (existingCrowd) {
            if (!existingCrowd.stopRoles.includes(stop.stopRole)) {
              existingCrowd.stopRoles.push(stop.stopRole);
            }
            existingCrowd.matchedRouteIds.push(route.id);
            existingCrowd.matchedRouteLabels.push(routeLabel);
          } else {
            crowdAdvisoryByStation.set(stop.stationId, {
              ...advisory,
              stopRoles: [stop.stopRole],
              matchedRouteIds: [route.id],
              matchedRouteLabels: [routeLabel],
            });
          }
        }

        const rawFacilities =
          liveStatusByStationId.get(stop.stationId)?.facilityState || {};
        for (const [subCategory, val] of Object.entries(rawFacilities)) {
          if (!isFacilityActive(val, now)) continue;
          if (val?.status !== 'BROKEN') continue;

          const topNotes = Array.isArray(val.topNotes)
            ? val.topNotes
            : val.topNote
              ? [val.topNote]
              : [];

          const advisory: RouteFacilityAdvisory = {
            stationId: stop.stationId,
            stationName: stop.stationName,
            stopRole: stop.stopRole,
            subCategory: val.subCategory || subCategory,
            status: 'BROKEN',
            reportCount: Number(val.reportCount) || 0,
            resolvedCount: Number(val.resolvedCount) || 0,
            topNote: topNotes[0] ?? null,
            topNotes,
            lastReportedAt: val.lastReportedAt ?? null,
            expiresAt: val.expiresAt ?? null,
          };
          routeFacilityAdvisories.push(advisory);

          const facKey = `${stop.stationId}:${advisory.subCategory}`;
          const existingFac = facilityAdvisoryByKey.get(facKey);
          if (existingFac) {
            if (!existingFac.stopRoles.includes(stop.stopRole)) {
              existingFac.stopRoles.push(stop.stopRole);
            }
            existingFac.matchedRouteIds.push(route.id);
            existingFac.matchedRouteLabels.push(routeLabel);
          } else {
            facilityAdvisoryByKey.set(facKey, {
              ...advisory,
              stopRoles: [stop.stopRole],
              matchedRouteIds: [route.id],
              matchedRouteLabels: [routeLabel],
            });
          }
        }
      }

      return {
        route,
        keyStopStationIds: keyStops.map((s) => s.stationId),
        alertCount: alerts.length,
        alerts,
        crowdAdvisories: routeCrowdAdvisories,
        facilityAdvisories: routeFacilityAdvisories,
      };
    });

    const matchedAlerts = Array.from(matchedByCardId.values());
    const crowdAdvisories = Array.from(crowdAdvisoryByStation.values());
    const facilityAdvisories = Array.from(facilityAdvisoryByKey.values());
    return {
      totalRoutes: routes.length,
      totalMatchedAlerts: matchedAlerts.length,
      totalCrowdAdvisories: crowdAdvisories.length,
      totalFacilityAdvisories: facilityAdvisories.length,
      matchedAlerts,
      crowdAdvisories,
      facilityAdvisories,
      routes: routeBreakdown,
    };
  }
}
