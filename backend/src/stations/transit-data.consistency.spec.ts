import { getAllStations } from '../../prisma/data/stations/index.js';
import { LINE_TERMINUS_NAMES } from '../../prisma/backfill-destinations.js';
import { TRANSIT_TRACKS, getCanonicalTrackLine } from './transit-tracks.js';
import { MANUAL_TRANSFER_WALKS } from './transit-graph.js';

describe('Transit data single-source-of-truth consistency', () => {
  const stations = getAllStations();
  const stationByName = new Map(stations.map((s) => [s.name, s]));
  const canonicalTrackLines = new Set(TRANSIT_TRACKS.map(getCanonicalTrackLine));

  it('has unique station names in getAllStations()', () => {
    expect(stationByName.size).toBe(stations.length);
  });

  it('ensures every station name in TRANSIT_TRACKS exists in getAllStations()', () => {
    const missing: string[] = [];

    for (const track of TRANSIT_TRACKS) {
      for (const name of track.stationNames) {
        if (!stationByName.has(name)) {
          missing.push(`${track.line}: ${name}`);
        }
      }
    }

    expect(missing).toEqual([]);
  });

  it('ensures every track has segmentMinutes.length === stationNames.length - 1 with valid positive integers', () => {
    for (const track of TRANSIT_TRACKS) {
      expect(
        track.segmentMinutes.length,
        `Track "${track.line}" segmentMinutes length mismatch`,
      ).toBe(track.stationNames.length - 1);

      for (const minutes of track.segmentMinutes) {
        expect(Number.isInteger(minutes)).toBe(true);
        expect(minutes).toBeGreaterThan(0);
      }
    }
  });

  it('ensures every station in TRANSIT_TRACKS lists the track canonical line in lineNames', () => {
    const mismatches: string[] = [];

    for (const track of TRANSIT_TRACKS) {
      const canonicalLine = getCanonicalTrackLine(track);
      for (const name of track.stationNames) {
        const station = stationByName.get(name);
        if (!station) continue;
        if (!station.lineNames.includes(canonicalLine)) {
          mismatches.push(
            `${name} missing "${canonicalLine}" (has: ${station.lineNames.join(', ')})`,
          );
        }
      }
    }

    expect(mismatches).toEqual([]);
  });

  it('ensures every station name in LINE_TERMINUS_NAMES exists in getAllStations()', () => {
    const missing: string[] = [];

    for (const [lineName, termini] of Object.entries(LINE_TERMINUS_NAMES)) {
      for (const name of termini) {
        if (!stationByName.has(name)) {
          missing.push(`${lineName}: ${name}`);
        }
      }
    }

    expect(missing).toEqual([]);
  });

  it('ensures every terminus on a tracked line belongs to that canonical line', () => {
    const mismatches: string[] = [];

    for (const [lineName, termini] of Object.entries(LINE_TERMINUS_NAMES)) {
      if (!canonicalTrackLines.has(lineName)) continue;
      const trackStationSet = new Set(
        TRANSIT_TRACKS.filter((t) => getCanonicalTrackLine(t) === lineName).flatMap(
          (t) => t.stationNames,
        ),
      );
      for (const name of termini) {
        if (!trackStationSet.has(name)) {
          mismatches.push(`${lineName}: ${name}`);
        }
      }
    }

    expect(mismatches).toEqual([]);
  });

  it('ensures every MANUAL_TRANSFER_WALKS endpoint exists in getAllStations()', () => {
    const missing: string[] = [];

    for (const pair of MANUAL_TRANSFER_WALKS) {
      if (!stationByName.has(pair.fromName)) missing.push(pair.fromName);
      if (!stationByName.has(pair.toName)) missing.push(pair.toName);
    }

    expect(missing).toEqual([]);
  });
});
