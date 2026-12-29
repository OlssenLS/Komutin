import { Injectable, Logger } from '@nestjs/common';
import {
  Station,
  StationLiveStatus,
  ReportCategory,
  TransportType,
} from '@prisma/client';
import { TRANSIT_TRACKS } from '../stations/transit-tracks.js';

export type FeedCardType =
  | 'SINGLE_STATION'
  | 'CORRIDOR_EVENT'
  | 'MULTI_LINE_EVENT'
  | 'MASSIVE_DELAY_EVENT';

export type DirectionScope = 'NONE' | 'ONE_WAY' | 'BOTH';
export type MergeScope = 'NONE' | 'LINE_SCOPED' | 'STATION_WIDE';

export interface MergedFeedCard {
  id: string;
  type: FeedCardType;
  primarySubCategory: string;
  title: string;
  headline: string; // compatibility
  category: ReportCategory;
  subCategory: string; // compatibility
  operator: string;
  stationId: string; // compatibility: anchor station
  stationName: string; // compatibility: anchor station name
  epicenterStationIds: string[];
  epicenterStationNames: string[];
  affectedDownstreamStationIds: string[];
  affectedDownstreamStationNames: string[];
  affectedStationIds: string[];
  affectedStationNames: string[];
  affectedLines: string[];
  totalReports: number;
  reportCount: number; // compatibility
  votes: {
    upvotes: number;
    downvotes: number;
    netScore: number;
  };
  isSkippedOrClosed: boolean;
  isStationClosed: boolean;
  isLineBlocked: boolean;
  directionScope: DirectionScope;
  mergeScope: MergeScope;
  downstreamImpact: string | null;
  crowdImpact: string | null;
  topNote: string | null; // compatibility
  topNotes: string[];
  status: 'ACTIVE';
  startedAt?: string;
  expiresAt?: string;
  updatedAt: Date;
}

export interface GraphEdge {
  targetId: string;
  targetName: string;
  edgeType: 'LINE' | 'TRANSFER_WALK';
  lineName?: string;
  isSharedTrackSegment?: boolean;
  distanceMeters?: number;
}

export const CAUSAL_PRIORITY: Record<string, number> = {
  FIRE_HAZARD: 100,
  FLOOD_WEATHER: 90,
  TRACK_INCIDENT: 80,
  PUBLIC_SECURITY: 70,
  INFRASTRUCTURE_FAULT: 60,
  OTHERS: 10,
};

export const ROOT_CAUSES = new Set([
  'FIRE_HAZARD',
  'FLOOD_WEATHER',
  'TRACK_INCIDENT',
  'PUBLIC_SECURITY',
  'INFRASTRUCTURE_FAULT',
]);

export const CAUSE_LABELS: Record<string, string> = {
  FIRE_HAZARD: 'Bahaya Kebakaran / Asap',
  FLOOD_WEATHER: 'Banjir / Cuaca Ekstrem',
  TRACK_INCIDENT: 'Kendala Jalur Rel',
  PUBLIC_SECURITY: 'Gangguan Keamanan / Publik',
  INFRASTRUCTURE_FAULT: 'Gangguan Infrastruktur',
  OTHERS: 'Kendala Operasional',
  MAJOR: 'Keterlambatan Massal',
};

const CROSS_OPERATOR_CLOSABLE_CAUSES = new Set([
  'FIRE_HAZARD',
  'PUBLIC_SECURITY',
]);

const RAIL_FAULT_SUBTYPES = new Set([
  'SIGNAL_FAILURE',
  'BROKEN_SWITCH',
  'TRACTION_POWER',
]);

export function getCauseLabel(subCategory: string): string {
  return CAUSE_LABELS[subCategory] || subCategory.replace(/_/g, ' ');
}

export function getStationOperator(station: Station): string {
  const types = station.supportedTypes || [];
  const primary = types.find((t) => t !== TransportType.TRANSIT);
  if (primary) return primary;
  return types[0] ?? 'UNKNOWN';
}

export function calculateHaversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6371000;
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

export function deduplicateNotes(notes: (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const n of notes) {
    if (!n || !n.trim()) continue;
    const clean = n.trim();
    const lower = clean.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      result.push(clean);
    }
  }
  return result.slice(0, 3);
}

export interface ComputedDisruptionMeta {
  directionScope: DirectionScope;
  isLineBlocked: boolean;
  isStationClosed: boolean;
  mergeScope: MergeScope;
}

export function computeDisruptionMeta(
  subCategory: string,
  entry: Record<string, any>,
): ComputedDisruptionMeta {
  const subType: string | null = entry.subType ?? null;
  const isStationClosed = Boolean(
    entry.isStationClosed ?? entry.isSkippedOrClosed ?? false,
  );

  switch (subCategory) {
    case 'TRACK_INCIDENT':
      return {
        directionScope: 'BOTH',
        isLineBlocked: true,
        isStationClosed,
        mergeScope: isStationClosed ? 'STATION_WIDE' : 'LINE_SCOPED',
      };
    case 'INFRASTRUCTURE_FAULT':
      if (subType === 'POWER_OUTAGE') {
        return {
          directionScope: 'NONE',
          isLineBlocked: false,
          isStationClosed,
          mergeScope: isStationClosed ? 'STATION_WIDE' : 'NONE',
        };
      }
      if (subType === 'ROLLING_STOCK_BREAKDOWN') {
        return {
          directionScope: 'ONE_WAY',
          isLineBlocked: true,
          isStationClosed,
          mergeScope: isStationClosed ? 'STATION_WIDE' : 'LINE_SCOPED',
        };
      }
      // SIGNAL_FAILURE | BROKEN_SWITCH | TRACTION_POWER (default)
      return {
        directionScope: 'BOTH',
        isLineBlocked: true,
        isStationClosed,
        mergeScope: isStationClosed ? 'STATION_WIDE' : 'LINE_SCOPED',
      };
    case 'FLOOD_WEATHER':
      return {
        directionScope: 'BOTH',
        isLineBlocked: true,
        isStationClosed,
        mergeScope: isStationClosed ? 'STATION_WIDE' : 'LINE_SCOPED',
      };
    case 'FIRE_HAZARD':
      return {
        directionScope: 'BOTH',
        isLineBlocked: true,
        isStationClosed,
        mergeScope: 'STATION_WIDE',
      };
    case 'PUBLIC_SECURITY':
      return {
        directionScope: 'BOTH',
        isLineBlocked: Boolean(entry.isLineBlocked || isStationClosed),
        isStationClosed,
        mergeScope: 'STATION_WIDE',
      };
    case 'OTHERS':
    default:
      return {
        directionScope: 'BOTH',
        isLineBlocked: Boolean(entry.isLineBlocked || isStationClosed),
        isStationClosed,
        mergeScope: isStationClosed ? 'STATION_WIDE' : 'LINE_SCOPED',
      };
  }
}

interface ActiveDisruptionNode {
  nodeKey: string;
  entryKey: string;
  stationId: string;
  stationName: string;
  operator: string;
  station: Station;
  subCategory: string;
  subType: string | null;
  reportCount: number;
  resolvedCount: number;
  isStationClosed: boolean;
  isLineBlocked: boolean;
  directionScope: DirectionScope;
  mergeScope: MergeScope;
  destinationStationId: string | null;
  topNotes: string[];
  affectedLineIds: string[];
  startedAt?: string;
  expiresAt: string;
  updatedAt: Date;
}

@Injectable()
export class EventMergingService {
  private readonly logger = new Logger(EventMergingService.name);

  /**
   * 1. Build the Directed Transit Graph G = (V, E_line ∪ E_transfer_walk)
   *    - Marks physical segments shared by >= 2 tracks of the same operator with isSharedTrackSegment = true.
   *    - Adds TRANSFER_WALK edges (<= 400m) only between stations that do not share a line track.
   */
  buildTopologyGraph(stations: Station[]): {
    adjacency: Map<string, GraphEdge[]>;
    stationById: Map<string, Station>;
    stationByName: Map<string, Station>;
    stationLineIndices: Map<string, Map<string, number>>;
    sharedSegmentLines: Map<string, Set<string>>;
  } {
    const adjacency = new Map<string, GraphEdge[]>();
    const stationById = new Map<string, Station>();
    const stationByName = new Map<string, Station>();
    const stationLineIndices = new Map<string, Map<string, number>>();
    const segmentLinesMap = new Map<string, Set<string>>();

    for (const s of stations) {
      stationById.set(s.id, s);
      stationByName.set(s.name.trim().toLowerCase(), s);
      adjacency.set(s.id, []);
    }

    // Detect shared physical track segments (same directed station pair on >= 2 tracks)
    for (const track of TRANSIT_TRACKS) {
      const lineMap = new Map<string, number>();
      track.stationNames.forEach((name, idx) => {
        const key = name.trim().toLowerCase();
        if (!lineMap.has(key)) {
          lineMap.set(key, idx);
        }
      });
      stationLineIndices.set(track.line, lineMap);

      for (let i = 0; i < track.stationNames.length - 1; i++) {
        const stA = stationByName.get(track.stationNames[i].trim().toLowerCase());
        const stB = stationByName.get(track.stationNames[i + 1].trim().toLowerCase());
        if (!stA || !stB || stA.id === stB.id) continue;

        const opA = getStationOperator(stA);
        const opB = getStationOperator(stB);
        if (opA !== opB) continue;

        const fwdKey = `${stA.id}->${stB.id}`;
        const revKey = `${stB.id}->${stA.id}`;
        if (!segmentLinesMap.has(fwdKey)) segmentLinesMap.set(fwdKey, new Set());
        if (!segmentLinesMap.has(revKey)) segmentLinesMap.set(revKey, new Set());
        segmentLinesMap.get(fwdKey)!.add(track.line);
        segmentLinesMap.get(revKey)!.add(track.line);
      }
    }

    const addEdge = (
      fromId: string,
      toId: string,
      edgeType: 'LINE' | 'TRANSFER_WALK',
      lineName?: string,
      isSharedTrackSegment?: boolean,
      distanceMeters?: number,
    ) => {
      const fromEdges = adjacency.get(fromId) || [];
      const toStation = stationById.get(toId);
      if (!toStation) return;

      const exists = fromEdges.some(
        (e) =>
          e.targetId === toId &&
          e.edgeType === edgeType &&
          e.lineName === lineName,
      );
      if (!exists) {
        fromEdges.push({
          targetId: toId,
          targetName: toStation.name,
          edgeType,
          lineName,
          isSharedTrackSegment,
          distanceMeters,
        });
        adjacency.set(fromId, fromEdges);
      }
    };

    // 1a. Directed E_line edges
    for (const track of TRANSIT_TRACKS) {
      for (let i = 0; i < track.stationNames.length - 1; i++) {
        const stA = stationByName.get(track.stationNames[i].trim().toLowerCase());
        const stB = stationByName.get(track.stationNames[i + 1].trim().toLowerCase());
        if (stA && stB && stA.id !== stB.id) {
          const isShared = (segmentLinesMap.get(`${stA.id}->${stB.id}`)?.size || 0) > 1;
          addEdge(stA.id, stB.id, 'LINE', track.line, isShared);
          addEdge(stB.id, stA.id, 'LINE', track.line, isShared);
        }
      }
    }

    // 1b. TRANSFER_WALK edges (<= 400m between stations that do not share any line track)
    const stationLineTracksMap = new Map<string, Set<string>>();
    for (const track of TRANSIT_TRACKS) {
      for (const name of track.stationNames) {
        const key = name.trim().toLowerCase();
        if (!stationLineTracksMap.has(key)) {
          stationLineTracksMap.set(key, new Set());
        }
        stationLineTracksMap.get(key)!.add(track.line);
      }
    }

    for (let i = 0; i < stations.length; i++) {
      for (let j = i + 1; j < stations.length; j++) {
        const u = stations[i];
        const v = stations[j];

        const uLines =
          stationLineTracksMap.get(u.name.trim().toLowerCase()) ||
          new Set(u.lineNames || []);
        const vLines =
          stationLineTracksMap.get(v.name.trim().toLowerCase()) ||
          new Set(v.lineNames || []);

        let sharesAnyLine = false;
        for (const line of uLines) {
          if (vLines.has(line)) {
            sharesAnyLine = true;
            break;
          }
        }
        if (sharesAnyLine) continue;

        const dist = calculateHaversineMeters(
          u.latitude,
          u.longitude,
          v.latitude,
          v.longitude,
        );
        if (dist <= 400) {
          addEdge(u.id, v.id, 'TRANSFER_WALK', undefined, false, dist);
          addEdge(v.id, u.id, 'TRANSFER_WALK', undefined, false, dist);
        }
      }
    }

    return {
      adjacency,
      stationById,
      stationByName,
      stationLineIndices,
      sharedSegmentLines: segmentLinesMap,
    };
  }

  /**
   * 3-Pass Synthesis Pipeline:
   * Pass 1: Impact-gated Disruption Graph Clustering (Scenarios A, B, and C)
   *         + contiguous downstream DELAY absorption (respecting ONE_WAY/BOTH/NONE, LINE_SCOPED/STATION_WIDE, TRANSFER_WALK)
   * Pass 2: Standalone Massive Corridor Delay (MASSIVE_DELAY_EVENT >= 3 contiguous stations with majorCount >= 3)
   * Pass 3: Deterministic sort by severity weight, totalReports desc, updatedAt desc
   */
  synthesizeFeed(
    allStations: Station[],
    liveStatuses: (StationLiveStatus & { station?: Station })[],
    now: Date = new Date(),
  ): MergedFeedCard[] {
    const {
      adjacency,
      stationById,
      stationByName,
      stationLineIndices,
      sharedSegmentLines,
    } = this.buildTopologyGraph(allStations);

    const liveStatusByStationId = new Map<string, StationLiveStatus>();
    for (const ls of liveStatuses) {
      liveStatusByStationId.set(ls.stationId, ls);
    }

    // --- Pass 1: Collect active disruption nodes (supporting multiple disruptions per station) ---
    const allActiveNodes: ActiveDisruptionNode[] = [];
    const activeNodesByStationId = new Map<string, ActiveDisruptionNode[]>();

    for (const ls of liveStatuses) {
      const station = ls.station || stationById.get(ls.stationId);
      if (!station) continue;

      const operator = getStationOperator(station);
      const disruptionState = (ls.disruptionState as Record<string, any>) || {};

      for (const [entryKey, entry] of Object.entries(disruptionState)) {
        if (
          !entry ||
          entry.status !== 'ACTIVE' ||
          !entry.expiresAt ||
          new Date(entry.expiresAt) <= now
        ) {
          continue;
        }

        const subCategory = entry.subCategory || entryKey.split(':')[0];
        const meta = computeDisruptionMeta(subCategory, entry);
        const topNotes = Array.isArray(entry.topNotes)
          ? entry.topNotes
          : entry.topNote
            ? [entry.topNote]
            : [];

        const node: ActiveDisruptionNode = {
          nodeKey: `${station.id}::${entryKey}`,
          entryKey,
          stationId: station.id,
          stationName: station.name,
          operator,
          station,
          subCategory,
          subType: entry.subType ?? null,
          reportCount: Number(entry.reportCount) || 0,
          resolvedCount: Number(entry.resolvedCount) || 0,
          isStationClosed: meta.isStationClosed,
          isLineBlocked: meta.isLineBlocked,
          directionScope: meta.directionScope,
          mergeScope: meta.mergeScope,
          destinationStationId: entry.destinationStationId ?? null,
          topNotes,
          affectedLineIds: Array.isArray(entry.affectedLineIds)
            ? entry.affectedLineIds
            : [],
          startedAt: entry.startedAt,
          expiresAt: entry.expiresAt,
          updatedAt: ls.updatedAt,
        };

        allActiveNodes.push(node);
        const list = activeNodesByStationId.get(station.id) || [];
        list.push(node);
        activeNodesByStationId.set(station.id, list);
      }
    }

    // Deterministic ordering: highest causal priority first, then stationId, then entryKey
    allActiveNodes.sort((a, b) => {
      const prioDiff =
        (CAUSAL_PRIORITY[b.subCategory] || 0) -
        (CAUSAL_PRIORITY[a.subCategory] || 0);
      if (prioDiff !== 0) return prioDiff;
      if (a.stationId !== b.stationId) {
        return a.stationId.localeCompare(b.stationId);
      }
      return a.entryKey.localeCompare(b.entryKey);
    });

    // Global Feed impact gate: only cluster nodes with isLineBlocked or isStationClosed.
    // (Low-impact OTHERS can still attach to an active parent node if one exists.)
    const globalCandidateNodes = allActiveNodes.filter(
      (n) => n.isLineBlocked || n.isStationClosed,
    );

    // Check if an INFRASTRUCTURE_FAULT (rail fault) hits multiple lines at the same hub
    const getEffectiveMergeScope = (node: ActiveDisruptionNode): MergeScope => {
      if (node.isStationClosed) return 'STATION_WIDE';
      if (
        node.subCategory === 'INFRASTRUCTURE_FAULT' &&
        node.subType &&
        RAIL_FAULT_SUBTYPES.has(node.subType) &&
        new Set(node.affectedLineIds).size > 1
      ) {
        return 'STATION_WIDE';
      }
      return node.mergeScope;
    };

    const getAllowedLinesForNode = (node: ActiveDisruptionNode): Set<string> => {
      if (node.affectedLineIds.length > 0) {
        return new Set(node.affectedLineIds);
      }
      return new Set(node.station.lineNames || []);
    };

    const visitedNodes = new Set<string>();
    const clusters: ActiveDisruptionNode[][] = [];

    for (const startNode of globalCandidateNodes) {
      if (visitedNodes.has(startNode.nodeKey)) continue;

      const cluster: ActiveDisruptionNode[] = [];
      const queue: ActiveDisruptionNode[] = [startNode];
      visitedNodes.add(startNode.nodeKey);

      const clusterRootCause = startNode.subCategory;
      const clusterOperator = startNode.operator;
      let clusterMergeScope = getEffectiveMergeScope(startNode);
      const clusterAllowedLines = getAllowedLinesForNode(startNode);

      while (queue.length > 0) {
        const curr = queue.shift()!;
        cluster.push(curr);

        // Attach any co-located OTHERS node on the same station (inherits parent)
        const sameStationNodes = activeNodesByStationId.get(curr.stationId) || [];
        for (const coNode of sameStationNodes) {
          if (visitedNodes.has(coNode.nodeKey)) continue;
          if (coNode.subCategory === 'OTHERS') {
            visitedNodes.add(coNode.nodeKey);
            queue.push(coNode);
          }
        }

        const edges = adjacency.get(curr.stationId) || [];
        for (const edge of edges) {
          const nbrStation = stationById.get(edge.targetId);
          if (!nbrStation) continue;
          const nbrOperator = getStationOperator(nbrStation);

          // Scenario C: Cross-operator / TRANSFER_WALK hard stop
          if (edge.edgeType === 'TRANSFER_WALK' || nbrOperator !== clusterOperator) {
            const nbrCandidates = activeNodesByStationId.get(edge.targetId) || [];
            const canCrossWalk =
              CROSS_OPERATOR_CLOSABLE_CAUSES.has(clusterRootCause) &&
              curr.isStationClosed &&
              nbrCandidates.some(
                (n) =>
                  !visitedNodes.has(n.nodeKey) &&
                  (n.subCategory === clusterRootCause || n.subCategory === 'OTHERS') &&
                  n.isStationClosed,
              );
            if (!canCrossWalk) {
              continue;
            }
          }

          // Scenario B1: LINE_SCOPED does not cross onto unrelated lines at a transfer hub
          if (
            edge.edgeType === 'LINE' &&
            clusterMergeScope === 'LINE_SCOPED' &&
            edge.lineName &&
            !clusterAllowedLines.has(edge.lineName) &&
            !edge.isSharedTrackSegment
          ) {
            continue;
          }

          const nbrNodes = activeNodesByStationId.get(edge.targetId) || [];
          for (const nbr of nbrNodes) {
            if (visitedNodes.has(nbr.nodeKey)) continue;

            // Only merge same root cause, or OTHERS inheriting parent
            const isCompatibleCause =
              nbr.subCategory === clusterRootCause ||
              nbr.subCategory === 'OTHERS';
            if (!isCompatibleCause) continue;

            // When crossing TRANSFER_WALK to another operator, both must be closed
            if (
              edge.edgeType === 'TRANSFER_WALK' &&
              nbr.operator !== clusterOperator &&
              !(
                CROSS_OPERATOR_CLOSABLE_CAUSES.has(clusterRootCause) &&
                curr.isStationClosed &&
                nbr.isStationClosed
              )
            ) {
              continue;
            }

            // If a neighbor is also LINE_SCOPED on a completely different explicit line, skip
            if (
              edge.edgeType === 'LINE' &&
              clusterMergeScope === 'LINE_SCOPED' &&
              !edge.isSharedTrackSegment &&
              nbr.subCategory !== 'OTHERS' &&
              nbr.affectedLineIds.length > 0 &&
              edge.lineName &&
              !nbr.affectedLineIds.includes(edge.lineName)
            ) {
              continue;
            }

            // Include shared-track segment lines if spilling over
            if (edge.isSharedTrackSegment) {
              const segLines = sharedSegmentLines.get(
                `${curr.stationId}->${nbr.stationId}`,
              );
              if (segLines) {
                segLines.forEach((l) => clusterAllowedLines.add(l));
              }
            }

            if (getEffectiveMergeScope(nbr) === 'STATION_WIDE') {
              clusterMergeScope = 'STATION_WIDE';
            }

            visitedNodes.add(nbr.nodeKey);
            queue.push(nbr);
          }
        }
      }

      clusters.push(cluster);
    }

    const disruptionCards: MergedFeedCard[] = [];
    const absorbedDelayStationIds = new Set<string>();
    const epicenterAllStationIds = new Set<string>();

    for (const cluster of clusters) {
      for (const n of cluster) {
        epicenterAllStationIds.add(n.stationId);
      }

      const sortedByPriority = [...cluster].sort((a, b) => {
        const prioDiff =
          (CAUSAL_PRIORITY[b.subCategory] || 0) -
          (CAUSAL_PRIORITY[a.subCategory] || 0);
        if (prioDiff !== 0) return prioDiff;
        return a.stationId.localeCompare(b.stationId);
      });

      const anchorNode = sortedByPriority[0];
      const headlineSubCategory = anchorNode.subCategory;
      const causeLabel = getCauseLabel(headlineSubCategory);
      const eventOperator = anchorNode.operator;
      const isStationClosed = cluster.some((n) => n.isStationClosed);
      const isLineBlocked = cluster.some((n) => n.isLineBlocked);

      // Compute effective mergeScope for the cluster
      let mergeScope: MergeScope = isStationClosed
        ? 'STATION_WIDE'
        : getEffectiveMergeScope(anchorNode);
      if (cluster.some((n) => getEffectiveMergeScope(n) === 'STATION_WIDE')) {
        mergeScope = 'STATION_WIDE';
      }

      // Compute allowed lines for Scenario B1 vs B2
      const allowedLines = new Set<string>();
      for (const n of cluster) {
        const lines =
          n.affectedLineIds.length > 0
            ? n.affectedLineIds
            : n.station.lineNames || [];
        lines.forEach((l) => allowedLines.add(l));
      }

      // Unique epicenter stations preserving deterministic order
      const uniqueEpicenterMap = new Map<string, ActiveDisruptionNode>();
      for (const n of cluster) {
        if (!uniqueEpicenterMap.has(n.stationId)) {
          uniqueEpicenterMap.set(n.stationId, n);
        }
      }
      const uniqueEpicenters = Array.from(uniqueEpicenterMap.values());
      const epicenterStationIds = uniqueEpicenters.map((n) => n.stationId);
      const epicenterStationNames = uniqueEpicenters.map((n) => n.stationName);

      // Determine directionScope (with ONE_WAY auto-escalation to BOTH if opposite delays appear)
      let directionScope: DirectionScope = anchorNode.directionScope;
      const isOneWayAnchor =
        directionScope === 'ONE_WAY' &&
        Boolean(anchorNode.destinationStationId) &&
        uniqueEpicenters.length === 1;

      const forwardLineSet = new Map<string, number>(); // lineName -> +1 or -1
      if (isOneWayAnchor && anchorNode.destinationStationId) {
        const destStation = stationById.get(anchorNode.destinationStationId);
        if (destStation) {
          for (const lineName of allowedLines) {
            const lineIndices = stationLineIndices.get(lineName);
            if (!lineIndices) continue;
            const startIdx = lineIndices.get(anchorNode.stationName.trim().toLowerCase());
            const destIdx = lineIndices.get(destStation.name.trim().toLowerCase());
            if (startIdx !== undefined && destIdx !== undefined && startIdx !== destIdx) {
              forwardLineSet.set(lineName, destIdx > startIdx ? 1 : -1);
            }
          }
        }
      }

      // Helper to traverse contiguous downstream DELAY stations
      const walkDownstreamDelays = (restrictOneWay: boolean) => {
        const foundIds: string[] = [];
        const foundLines = new Set<string>();
        const visitedStations = new Set<string>(epicenterStationIds);
        const bfsQueue: { stationId: string; operator: string }[] =
          uniqueEpicenters.map((n) => ({
            stationId: n.stationId,
            operator: n.operator,
          }));

        while (bfsQueue.length > 0) {
          const { stationId: currId, operator: currOp } = bfsQueue.shift()!;
          const currStation = stationById.get(currId);
          const edges = adjacency.get(currId) || [];

          for (const edge of edges) {
            if (edge.edgeType === 'TRANSFER_WALK') continue;
            const nbrStation = stationById.get(edge.targetId);
            if (!nbrStation) continue;
            const nbrOp = getStationOperator(nbrStation);

            // Hard stop across operators
            if (nbrOp !== eventOperator && nbrOp !== currOp) continue;

            // Scenario B1: do not cross onto another line when LINE_SCOPED
            // (except shared physical track segments)
            if (
              mergeScope === 'LINE_SCOPED' &&
              edge.lineName &&
              !allowedLines.has(edge.lineName) &&
              !edge.isSharedTrackSegment
            ) {
              continue;
            }

            // Direction check for ONE_WAY (ROLLING_STOCK_BREAKDOWN)
            if (
              restrictOneWay &&
              currId === anchorNode.stationId &&
              edge.lineName &&
              forwardLineSet.has(edge.lineName) &&
              currStation
            ) {
              const lineIndices = stationLineIndices.get(edge.lineName);
              const currIdx = lineIndices?.get(currStation.name.trim().toLowerCase());
              const nbrIdx = lineIndices?.get(nbrStation.name.trim().toLowerCase());
              const dir = forwardLineSet.get(edge.lineName)!;
              if (
                currIdx !== undefined &&
                nbrIdx !== undefined &&
                Math.sign(nbrIdx - currIdx) !== dir
              ) {
                continue;
              }
            }

            if (visitedStations.has(edge.targetId)) continue;
            const nbrLs = liveStatusByStationId.get(edge.targetId);

            // Determine line filter for delay lookup
            const lineFilter =
              mergeScope === 'STATION_WIDE' || edge.isSharedTrackSegment
                ? undefined
                : edge.lineName;

            if (this.hasActiveDelay(nbrLs, now, lineFilter)) {
              visitedStations.add(edge.targetId);
              foundIds.push(edge.targetId);
              if (edge.lineName) {
                foundLines.add(edge.lineName);
              }
              if (edge.isSharedTrackSegment) {
                const segLines = sharedSegmentLines.get(`${currId}->${edge.targetId}`);
                segLines?.forEach((l) => foundLines.add(l));
              }
              bfsQueue.push({ stationId: edge.targetId, operator: nbrOp });
            }
          }
        }

        return { foundIds, foundLines };
      };

      // Check opposite-side delays for ONE_WAY auto-escalation
      let downstreamResult = { foundIds: [] as string[], foundLines: new Set<string>() };
      if (isOneWayAnchor && forwardLineSet.size > 0) {
        const oneWay = walkDownstreamDelays(true);
        const bothWays = walkDownstreamDelays(false);
        if (bothWays.foundIds.length > oneWay.foundIds.length) {
          // Opposite delays detected -> auto-escalate to BOTH
          directionScope = 'BOTH';
          downstreamResult = bothWays;
        } else {
          downstreamResult = oneWay;
        }
      } else if (directionScope !== 'NONE') {
        downstreamResult = walkDownstreamDelays(false);
      }

      const affectedDownstreamStationIds = downstreamResult.foundIds;
      const affectedDownstreamStationNames = affectedDownstreamStationIds
        .map((id) => stationById.get(id)?.name)
        .filter((name): name is string => Boolean(name));

      for (const id of affectedDownstreamStationIds) {
        absorbedDelayStationIds.add(id);
      }

      // Crowd impact across epicenter + absorbed downstream stations
      const crowdStationNames: string[] = [];
      const allTouchedIds = [...epicenterStationIds, ...affectedDownstreamStationIds];
      for (const id of allTouchedIds) {
        const ls = liveStatusByStationId.get(id);
        const st = stationById.get(id);
        if (st && this.isStationCrowded(ls, now)) {
          crowdStationNames.push(st.name);
        }
      }

      // Affected lines
      const affectedLinesSet = new Set<string>();
      if (mergeScope === 'STATION_WIDE') {
        const touchedNames = new Set(
          allTouchedIds
            .map((id) => stationById.get(id)?.name.trim().toLowerCase())
            .filter((n): n is string => Boolean(n)),
        );
        for (const track of TRANSIT_TRACKS) {
          const touchesCluster = track.stationNames.some((name) =>
            touchedNames.has(name.trim().toLowerCase()),
          );
          if (!touchesCluster) continue;
          // Ensure we only include lines belonging to the same operator (unless cross-operator closed)
          const sameOp = track.stationNames.some((name) => {
            const st = stationByName.get(name.trim().toLowerCase());
            return st && getStationOperator(st) === eventOperator;
          });
          if (sameOp || cluster.some((n) => n.operator !== eventOperator)) {
            affectedLinesSet.add(track.line);
          }
        }
      } else {
        allowedLines.forEach((l) => affectedLinesSet.add(l));
        downstreamResult.foundLines.forEach((l) => affectedLinesSet.add(l));
      }
      const affectedLines = Array.from(affectedLinesSet);

      const affectedStationIds = allTouchedIds;
      const affectedStationNames = affectedStationIds
        .map((id) => stationById.get(id)?.name)
        .filter((name): name is string => Boolean(name));

      const totalReports = cluster.reduce((sum, n) => sum + n.reportCount, 0);
      const totalResolved = cluster.reduce((sum, n) => sum + n.resolvedCount, 0);
      const topNotes = deduplicateNotes(cluster.flatMap((n) => n.topNotes));
      const newestUpdatedAt = new Date(
        Math.max(...cluster.map((n) => new Date(n.updatedAt).getTime())),
      );

      // Accurate min(startedAt) / max(expiresAt) across epicenter nodes
      const startedTimestamps = cluster
        .map((n) => (n.startedAt ? new Date(n.startedAt).getTime() : NaN))
        .filter((t) => !Number.isNaN(t));
      const minStartedAt =
        startedTimestamps.length > 0
          ? new Date(Math.min(...startedTimestamps)).toISOString()
          : undefined;
      const maxExpiresAt = new Date(
        Math.max(...cluster.map((n) => new Date(n.expiresAt).getTime())),
      ).toISOString();

      // Card classification & deterministic titles
      let type: FeedCardType;
      let title: string;

      if (uniqueEpicenters.length === 1 && affectedLines.length <= 1) {
        type = 'SINGLE_STATION';
        title = `${causeLabel} di ${anchorNode.stationName}`;
      } else if (affectedLines.length === 1) {
        type = 'CORRIDOR_EVENT';
        const lineName = affectedLines[0];
        const lineIndices = stationLineIndices.get(lineName);
        const sortedAlongLine = [...uniqueEpicenters].sort((a, b) => {
          const idxA = lineIndices?.get(a.stationName.trim().toLowerCase()) ?? 999;
          const idxB = lineIndices?.get(b.stationName.trim().toLowerCase()) ?? 999;
          return idxA - idxB;
        });
        const startStation = sortedAlongLine[0].stationName;
        const endStation = sortedAlongLine[sortedAlongLine.length - 1].stationName;
        title =
          startStation === endStation
            ? `${causeLabel} di ${startStation} (${lineName})`
            : `${causeLabel}: ${startStation} – ${endStation} (${lineName})`;
      } else {
        type = 'MULTI_LINE_EVENT';
        const otherEpicenter = uniqueEpicenters.find(
          (n) => n.stationId !== anchorNode.stationId,
        );
        title = otherEpicenter
          ? `${causeLabel}: Area ${anchorNode.stationName} – ${otherEpicenter.stationName} (${affectedLines.length} Lintas Terdampak)`
          : `${causeLabel} di ${anchorNode.stationName} (${affectedLines.length} Lintas Terdampak)`;
      }

      const downstreamImpact =
        affectedDownstreamStationNames.length > 0
          ? `Keterlambatan berimbas hingga ${affectedDownstreamStationNames.join(', ')}`
          : null;
      const crowdImpact =
        crowdStationNames.length > 0
          ? `Kepadatan tinggi di ${[...new Set(crowdStationNames)].join(', ')}`
          : null;

      disruptionCards.push({
        id: `${type.toLowerCase()}-${anchorNode.stationId}-${headlineSubCategory.toLowerCase()}`,
        type,
        primarySubCategory: headlineSubCategory,
        title,
        headline: title,
        category: ReportCategory.DISRUPTION,
        subCategory: headlineSubCategory,
        operator: eventOperator,
        stationId: anchorNode.stationId,
        stationName: anchorNode.stationName,
        epicenterStationIds,
        epicenterStationNames,
        affectedDownstreamStationIds,
        affectedDownstreamStationNames,
        affectedStationIds,
        affectedStationNames,
        affectedLines,
        totalReports,
        reportCount: totalReports,
        votes: {
          upvotes: totalReports,
          downvotes: totalResolved,
          netScore: totalReports - totalResolved,
        },
        isSkippedOrClosed: isStationClosed,
        isStationClosed,
        isLineBlocked,
        directionScope,
        mergeScope,
        downstreamImpact,
        crowdImpact,
        topNote: topNotes[0] || null,
        topNotes,
        status: 'ACTIVE',
        startedAt: minStartedAt,
        expiresAt: maxExpiresAt,
        updatedAt: newestUpdatedAt,
      });
    }

    // --- Pass 2: Standalone Massive Corridor Delay (MASSIVE_DELAY_EVENT) ---
    const delayCards: MergedFeedCard[] = [];
    const handledPass2Stations = new Set<string>();

    for (const track of TRANSIT_TRACKS) {
      const lineName = track.line;
      let currentRun: Station[] = [];

      const flushRun = () => {
        if (currentRun.length >= 3) {
          const runStations = [...currentRun];
          runStations.forEach((s) => handledPass2Stations.add(s.id));

          const runStationIds = runStations.map((s) => s.id);
          const runStationNames = runStations.map((s) => s.name);
          const startStation = runStations[0].name;
          const endStation = runStations[runStations.length - 1].name;
          const title = `Keterlambatan Massal: ${startStation} – ${endStation} (${lineName})`;
          const op = getStationOperator(runStations[0]);

          let totalReports = 0;
          let totalResolved = 0;
          const allNotes: string[] = [];
          const crowdNames: string[] = [];
          let maxUpdatedAt = new Date(0);

          for (const s of runStations) {
            const ls = liveStatusByStationId.get(s.id);
            if (!ls) continue;
            if (new Date(ls.updatedAt) > maxUpdatedAt) {
              maxUpdatedAt = new Date(ls.updatedAt);
            }
            if (this.isStationCrowded(ls, now)) {
              crowdNames.push(s.name);
            }
            const delayState = (ls.delayState as Record<string, any>) || {};
            for (const [key, entry] of Object.entries(delayState)) {
              if (
                entry &&
                Number(entry.majorCount) >= 3 &&
                entry.expiresAt &&
                new Date(entry.expiresAt) > now &&
                this.delayMatchesLine(key, entry, lineName)
              ) {
                totalReports += Number(entry.majorCount) || 0;
                totalResolved += Number(entry.resolvedCount) || 0;
                if (Array.isArray(entry.topNotes)) {
                  allNotes.push(...entry.topNotes);
                }
              }
            }
          }

          const crowdImpact =
            crowdNames.length > 0
              ? `Kepadatan tinggi di ${[...new Set(crowdNames)].join(', ')}`
              : null;

          delayCards.push({
            id: `massive-delay-${runStations[0].id}-${lineName.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
            type: 'MASSIVE_DELAY_EVENT',
            primarySubCategory: 'MAJOR',
            title,
            headline: title,
            category: ReportCategory.DELAY,
            subCategory: 'MAJOR',
            operator: op,
            stationId: runStations[0].id,
            stationName: runStations[0].name,
            epicenterStationIds: runStationIds,
            epicenterStationNames: runStationNames,
            affectedDownstreamStationIds: [],
            affectedDownstreamStationNames: [],
            affectedStationIds: runStationIds,
            affectedStationNames: runStationNames,
            affectedLines: [lineName],
            totalReports,
            reportCount: totalReports,
            votes: {
              upvotes: totalReports,
              downvotes: totalResolved,
              netScore: totalReports - totalResolved,
            },
            isSkippedOrClosed: false,
            isStationClosed: false,
            isLineBlocked: false,
            directionScope: 'BOTH',
            mergeScope: 'LINE_SCOPED',
            downstreamImpact: null,
            crowdImpact,
            topNote: allNotes[0] || null,
            topNotes: deduplicateNotes(allNotes),
            status: 'ACTIVE',
            updatedAt: maxUpdatedAt.getTime() > 0 ? maxUpdatedAt : now,
          });
        }
        currentRun = [];
      };

      for (const stationName of track.stationNames) {
        const s = stationByName.get(stationName.trim().toLowerCase());
        if (!s) {
          flushRun();
          continue;
        }

        const isDisrupted = epicenterAllStationIds.has(s.id);
        const isAbsorbed = absorbedDelayStationIds.has(s.id);
        const isAlreadyHandled = handledPass2Stations.has(s.id);
        const ls = liveStatusByStationId.get(s.id);
        const hasMajorDelay =
          !isDisrupted &&
          !isAbsorbed &&
          !isAlreadyHandled &&
          this.hasActiveMajorDelayOnLine(ls, lineName, now);

        if (hasMajorDelay) {
          currentRun.push(s);
        } else {
          flushRun();
        }
      }
      flushRun();
    }

    // --- Pass 3: Sort & Return ---
    const SEVERITY_WEIGHT: Record<FeedCardType, number> = {
      MULTI_LINE_EVENT: 400,
      CORRIDOR_EVENT: 300,
      SINGLE_STATION: 200,
      MASSIVE_DELAY_EVENT: 100,
    };

    const combinedCards = [...disruptionCards, ...delayCards];
    combinedCards.sort((a, b) => {
      const weightA = SEVERITY_WEIGHT[a.type] || 0;
      const weightB = SEVERITY_WEIGHT[b.type] || 0;
      if (weightA !== weightB) return weightB - weightA;
      if (b.totalReports !== a.totalReports) return b.totalReports - a.totalReports;
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });

    return combinedCards;
  }

  private delayMatchesLine(key: string, entry: any, lineName: string): boolean {
    return (
      entry.lineName === lineName ||
      entry.lineId === lineName ||
      key.startsWith(`${lineName}:`) ||
      !entry.lineName
    );
  }

  private hasActiveDelay(
    ls: StationLiveStatus | undefined,
    now: Date,
    lineName?: string,
  ): boolean {
    if (!ls) return false;
    const delayState = (ls.delayState as Record<string, any>) || {};
    for (const [key, entry] of Object.entries(delayState)) {
      if (!entry || !entry.expiresAt || new Date(entry.expiresAt) <= now) {
        continue;
      }
      const total =
        (Number(entry.minorCount) || 0) +
        (Number(entry.mediumCount) || 0) +
        (Number(entry.majorCount) || 0);
      if (total <= 0) continue;
      if (!lineName || this.delayMatchesLine(key, entry, lineName)) {
        return true;
      }
    }
    return false;
  }

  private hasActiveMajorDelayOnLine(
    ls: StationLiveStatus | undefined,
    lineName: string,
    now: Date,
  ): boolean {
    if (!ls) return false;
    const delayState = (ls.delayState as Record<string, any>) || {};
    for (const [key, entry] of Object.entries(delayState)) {
      if (
        entry &&
        Number(entry.majorCount) >= 3 &&
        entry.expiresAt &&
        new Date(entry.expiresAt) > now &&
        this.delayMatchesLine(key, entry, lineName)
      ) {
        return true;
      }
    }
    return false;
  }

  private isStationCrowded(
    ls: StationLiveStatus | undefined,
    now: Date = new Date(),
  ): boolean {
    if (!ls) return false;
    const crowdState = (ls.crowdState as Record<string, any>) || {};
    const updatedAt = crowdState.updatedAt ? new Date(crowdState.updatedAt) : null;
    if (!updatedAt || now.getTime() - updatedAt.getTime() > 15 * 60 * 1000) {
      return false;
    }
    const high = Number(crowdState.high) || 0;
    const veryHigh = Number(crowdState.very_high) || 0;
    return high + veryHigh >= 1;
  }
}
