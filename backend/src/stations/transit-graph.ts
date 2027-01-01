import { Logger } from '@nestjs/common';
import { Station, TransportType } from '@prisma/client';
import { TRANSIT_TRACKS, getCanonicalTrackLine } from './transit-tracks.js';

const logger = new Logger('TransitGraph');

export interface GraphEdge {
  targetId: string;
  targetName: string;
  edgeType: 'LINE' | 'TRANSFER_WALK';
  lineName?: string;
  isSharedTrackSegment?: boolean;
  distanceMeters?: number;
  segmentMinutes?: number;
}

export interface TopologyGraph {
  adjacency: Map<string, GraphEdge[]>;
  stationById: Map<string, Station>;
  stationByName: Map<string, Station>;
  stationLineIndices: Map<string, Map<string, number>>;
  sharedSegmentLines: Map<string, Set<string>>;
}

/**
 * Curated walking connectors that exceed the automatic 400m radius rule
 * (e.g. Dukuh Atas pedestrian deck connecting LRT Jabodebek and MRT Jakarta).
 */
export const MANUAL_TRANSFER_WALKS: ReadonlyArray<{
  fromName: string;
  toName: string;
}> = [
  {
    fromName: 'Stasiun LRT Dukuh Atas Bank Syariah Indonesia',
    toName: 'Stasiun MRT Dukuh Atas BNI',
  },
];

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

/**
 * Shared directed transit graph builder G = (V, E_line ∪ E_transfer_walk).
 * Used by both EventMergingService and CommuteRouteService.
 *
 * - Uses canonical track line names (e.g. "Bogor Line (Nambo)" -> "Bogor Line")
 *   on LINE edges so they match Station.lineNames, while keeping per-track
 *   station index maps intact so branch lines never overwrite the trunk map.
 * - Marks segments shared by >= 2 canonical lines of the same operator as
 *   isSharedTrackSegment = true (e.g. LRT Jabodebek Dukuh Atas <-> Cawang).
 * - Adds automatic cross-line TRANSFER_WALK edges (<= 400m) plus curated
 *   MANUAL_TRANSFER_WALKS (e.g. LRT Dukuh Atas BSI <-> MRT Dukuh Atas BNI).
 */
export function buildTopologyGraph(stations: Station[]): TopologyGraph {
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

  // Build line indices and detect shared physical track segments
  for (const track of TRANSIT_TRACKS) {
    const canonicalLine = getCanonicalTrackLine(track);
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
      segmentLinesMap.get(fwdKey)!.add(canonicalLine);
      segmentLinesMap.get(revKey)!.add(canonicalLine);
    }
  }

  const addEdge = (
    fromId: string,
    toId: string,
    edgeType: 'LINE' | 'TRANSFER_WALK',
    lineName?: string,
    isSharedTrackSegment?: boolean,
    distanceMeters?: number,
    segmentMinutes?: number,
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
        segmentMinutes,
      });
      adjacency.set(fromId, fromEdges);
    }
  };

  // 1a. Directed E_line edges using canonical line names
  for (const track of TRANSIT_TRACKS) {
    const canonicalLine = getCanonicalTrackLine(track);
    const expectedSegments = track.stationNames.length - 1;
    const hasValidSegmentMinutes =
      Array.isArray(track.segmentMinutes) &&
      track.segmentMinutes.length === expectedSegments;

    if (!hasValidSegmentMinutes) {
      logger.warn(
        `Track "${track.line}" segmentMinutes length (${track.segmentMinutes?.length ?? 0}) does not match stationNames.length - 1 (${expectedSegments}); falling back to default hop minutes.`,
      );
    }

    for (let i = 0; i < expectedSegments; i++) {
      const stA = stationByName.get(track.stationNames[i].trim().toLowerCase());
      const stB = stationByName.get(track.stationNames[i + 1].trim().toLowerCase());
      if (stA && stB && stA.id !== stB.id) {
        const isShared = (segmentLinesMap.get(`${stA.id}->${stB.id}`)?.size || 0) > 1;
        const rawMinutes = hasValidSegmentMinutes ? track.segmentMinutes[i] : undefined;
        const segmentMinutes =
          typeof rawMinutes === 'number' && Number.isFinite(rawMinutes) && rawMinutes > 0
            ? rawMinutes
            : undefined;
        addEdge(stA.id, stB.id, 'LINE', canonicalLine, isShared, undefined, segmentMinutes);
        addEdge(stB.id, stA.id, 'LINE', canonicalLine, isShared, undefined, segmentMinutes);
      }
    }
  }

  // 1b. Automatic cross-line TRANSFER_WALK edges (<= 400m)
  const stationLineTracksMap = new Map<string, Set<string>>();
  for (const track of TRANSIT_TRACKS) {
    const canonicalLine = getCanonicalTrackLine(track);
    for (const name of track.stationNames) {
      const key = name.trim().toLowerCase();
      if (!stationLineTracksMap.has(key)) {
        stationLineTracksMap.set(key, new Set());
      }
      stationLineTracksMap.get(key)!.add(canonicalLine);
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

  // 1c. Curated manual TRANSFER_WALK edges (e.g. Dukuh Atas LRT <-> MRT skybridge)
  for (const pair of MANUAL_TRANSFER_WALKS) {
    const u = stationByName.get(pair.fromName.trim().toLowerCase());
    const v = stationByName.get(pair.toName.trim().toLowerCase());
    if (!u || !v || u.id === v.id) continue;

    const dist = calculateHaversineMeters(
      u.latitude,
      u.longitude,
      v.latitude,
      v.longitude,
    );
    addEdge(u.id, v.id, 'TRANSFER_WALK', undefined, false, dist);
    addEdge(v.id, u.id, 'TRANSFER_WALK', undefined, false, dist);
  }

  return {
    adjacency,
    stationById,
    stationByName,
    stationLineIndices,
    sharedSegmentLines: segmentLinesMap,
  };
}
