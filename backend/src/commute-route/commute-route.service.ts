import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { ReportsService, MergedFeedCard } from '../reports/reports.service.js';
import {
  TopologyGraph,
  buildTopologyGraph,
} from '../stations/transit-graph.js';
import { CreateSavedRouteDto } from './dto/create-saved-route.dto.js';

export const DEFAULT_HOP_MINUTES = 3;
export const SAME_NODE_TRANSFER_PENALTY = 5;
export const CROSS_OPERATOR_TRANSFER_PENALTY = 5;
export const WALK_SPEED_METERS_PER_MIN = 80;
export const CLOSED_STATION_PENALTY = 1000;
export const LINE_BLOCKED_PENALTY = 120;

export interface RouteSegment {
  stationId: string;
  stationName: string;
  lineName: string | null;
  edgeType: 'START' | 'LINE' | 'TRANSFER_WALK';
  minutes: number;
  distanceMeters?: number;
}

export interface ComputedRouteResult {
  originStationId: string;
  destinationStationId: string;
  estimatedMinutes: number;
  totalCost: number;
  transferCount: number;
  computedStationIds: string[];
  computedLineIds: string[];
  segments: RouteSegment[];
  usedClosedStationIds: string[];
  usedBlockedStationIds: string[];
}

interface DijkstraState {
  key: string;
  stationId: string;
  currentLine: string | null;
  cost: number;
  minutes: number;
  transfers: number;
}

/**
 * Pure weighted Dijkstra over (stationId, currentLine) states.
 * - Charges edge.segmentMinutes (falling back to DEFAULT_HOP_MINUTES) per LINE hop.
 * - Charges SAME_NODE_TRANSFER_PENALTY when switching lines at the same station
 *   (0 penalty when staying on a shared physical trunk segment).
 * - Charges walking minutes + CROSS_OPERATOR_TRANSFER_PENALTY on TRANSFER_WALK edges
 *   (and clears currentLine so boarding the target operator incurs no double penalty).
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
      usedClosedStationIds: [],
      usedBlockedStationIds: [],
    };
  }

  const startKey = `${originStationId}::START`;
  const dist = new Map<string, number>([[startKey, 0]]);
  const visited = new Set<string>();
  const prev = new Map<
    string,
    {
      fromKey: string;
      segment: RouteSegment;
      transfers: number;
      minutes: number;
      blockedStationId?: string;
    }
  >();

  const queue: DijkstraState[] = [
    {
      key: startKey,
      stationId: originStationId,
      currentLine: null,
      cost: 0,
      minutes: 0,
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

      if (edge.edgeType === 'TRANSFER_WALK') {
        const walkMinutes = Math.max(
          2,
          Math.ceil((edge.distanceMeters ?? 250) / WALK_SPEED_METERS_PER_MIN),
        );
        stepMinutes = walkMinutes + CROSS_OPERATOR_TRANSFER_PENALTY;
        transferInc = 1;
        // Reset line so boarding the destination line doesn't double-charge a transfer
        nextLine = null;
      } else {
        const edgeLine = edge.lineName ?? 'UNKNOWN';
        const sharedLines = graph.sharedSegmentLines.get(
          `${curr.stationId}->${nextStationId}`,
        );
        const staysOnSharedTrunk =
          Boolean(edge.isSharedTrackSegment) &&
          Boolean(curr.currentLine) &&
          Boolean(sharedLines?.has(curr.currentLine!));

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
      const nextTransfers = curr.transfers + transferInc;
      const nextKey = `${nextStationId}::${nextLine ?? 'WALK'}`;

      if (!visited.has(nextKey) && nextCost < (dist.get(nextKey) ?? Infinity)) {
        dist.set(nextKey, nextCost);
        prev.set(nextKey, {
          fromKey: curr.key,
          transfers: nextTransfers,
          minutes: nextMinutes,
          blockedStationId,
          segment: {
            stationId: nextStationId,
            stationName: edge.targetName,
            lineName: edge.edgeType === 'LINE' ? nextLine : null,
            edgeType: edge.edgeType,
            minutes: stepMinutes,
            ...(edge.distanceMeters !== undefined
              ? { distanceMeters: edge.distanceMeters }
              : {}),
          },
        });
        queue.push({
          key: nextKey,
          stationId: nextStationId,
          currentLine: nextLine,
          cost: nextCost,
          minutes: nextMinutes,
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
    estimatedMinutes: goalState.minutes,
    totalCost: goalState.cost,
    transferCount: goalState.transfers,
    computedStationIds,
    computedLineIds,
    segments,
    usedClosedStationIds,
    usedBlockedStationIds,
  };
}

@Injectable()
export class CommuteRouteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reportsService: ReportsService,
  ) {}

  /**
   * GET /routes/compute
   * Computes optimal route factoring in active STATION_CLOSED / LINE_BLOCKED disruptions.
   */
  async computeLiveRoute(
    originStationId: string,
    destinationStationId: string,
  ): Promise<ComputedRouteResult> {
    const [stations, feed] = await Promise.all([
      this.prisma.station.findMany(),
      this.reportsService.getGlobalFeed(),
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

    const graph = buildTopologyGraph(stations);
    return computeRouteFromGraph(
      graph,
      originStationId,
      destinationStationId,
      closedStationIds,
      blockedStationIds,
      blockedStationLines,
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

    const stations = await this.prisma.station.findMany();
    const graph = buildTopologyGraph(stations);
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
   * Matches active Global Feed cards where affectedStationIds overlaps computedStationIds.
   */
  async getPersonalizedFeed(userId: string) {
    const [routes, globalFeed] = await Promise.all([
      this.getSavedRoutes(userId),
      this.reportsService.getGlobalFeed(),
    ]);

    const matchedByCardId = new Map<
      string,
      MergedFeedCard & { matchedRouteIds: string[]; matchedRouteLabels: string[] }
    >();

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

      return {
        route,
        alertCount: alerts.length,
        alerts,
      };
    });

    const matchedAlerts = Array.from(matchedByCardId.values());
    return {
      totalRoutes: routes.length,
      totalMatchedAlerts: matchedAlerts.length,
      matchedAlerts,
      routes: routeBreakdown,
    };
  }
}
