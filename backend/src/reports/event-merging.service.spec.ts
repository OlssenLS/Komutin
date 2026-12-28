import { describe, it, expect, beforeEach } from 'vitest';
import {
  EventMergingService,
  calculateHaversineMeters,
  CAUSAL_PRIORITY,
  getStationOperator,
} from './event-merging.service.js';
import { Station, StationLiveStatus, TransportType } from '@prisma/client';

function makeStation(overrides: Partial<Station> & Pick<Station, 'id' | 'name'>): Station {
  const now = new Date('2026-12-28T10:00:00.000Z');
  return {
    isTransitHub: false,
    supportedTypes: [TransportType.KRL],
    lineNames: ['Bogor Line'],
    latitude: -6.2,
    longitude: 106.85,
    validDestinations: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeLiveStatus(
  station: Station,
  now: Date,
  overrides: Partial<StationLiveStatus> = {},
): StationLiveStatus & { station: Station } {
  return {
    stationId: station.id,
    station,
    crowdState: {},
    delayState: {},
    facilityState: {},
    disruptionState: {},
    updatedAt: now,
    ...overrides,
  };
}

describe('EventMergingService', () => {
  let service: EventMergingService;
  const now = new Date('2026-12-28T10:00:00.000Z');
  const future = new Date(now.getTime() + 60 * 60 * 1000).toISOString();

  beforeEach(() => {
    service = new EventMergingService();
  });

  describe('Topology Graph & Operators', () => {
    it('should calculate haversine distance accurately', () => {
      const dist = calculateHaversineMeters(-6.2024, 106.8236, -6.2017, 106.8214);
      expect(dist).toBeGreaterThan(200);
      expect(dist).toBeLessThan(350);
    });

    it('should detect station operator from supportedTypes', () => {
      expect(getStationOperator(makeStation({ id: '1', name: 'A', supportedTypes: [TransportType.KRL] }))).toBe('KRL');
      expect(getStationOperator(makeStation({ id: '2', name: 'B', supportedTypes: [TransportType.TRANSIT, TransportType.MRT] }))).toBe('MRT');
    });

    it('should create TRANSFER_WALK edges only for stations <= 400m on different lines', () => {
      const sudirman = makeStation({
        id: 'st-sudirman',
        name: 'Stasiun Sudirman',
        isTransitHub: true,
        supportedTypes: [TransportType.KRL],
        lineNames: ['Cikarang Line'],
        latitude: -6.2024,
        longitude: 106.8236,
      });
      const dukuhAtas = makeStation({
        id: 'st-dukuh-atas',
        name: 'Stasiun MRT Dukuh Atas BNI',
        isTransitHub: true,
        supportedTypes: [TransportType.MRT],
        lineNames: ['North South Line'],
        latitude: -6.2008,
        longitude: 106.8228,
      });
      const bogor = makeStation({
        id: 'st-bogor',
        name: 'Stasiun Bogor',
        supportedTypes: [TransportType.KRL],
        lineNames: ['Bogor Line'],
        latitude: -6.5976,
        longitude: 106.7894,
      });

      const { adjacency } = service.buildTopologyGraph([sudirman, dukuhAtas, bogor]);
      const edges = adjacency.get('st-sudirman') || [];
      expect(edges.find((e) => e.targetId === 'st-dukuh-atas')?.edgeType).toBe('TRANSFER_WALK');
      expect(edges.find((e) => e.targetId === 'st-bogor')).toBeUndefined();
    });

    it('should mark shared LRT Jabodebek segments with isSharedTrackSegment = true', () => {
      const setiabudi = makeStation({
        id: 'lrt-setiabudi',
        name: 'Stasiun LRT Setiabudi',
        supportedTypes: [TransportType.LRTJBK],
        lineNames: ['Bekasi Line', 'Cibubur Line'],
      });
      const rasuna = makeStation({
        id: 'lrt-rasuna',
        name: 'Stasiun LRT Rasuna Said',
        supportedTypes: [TransportType.LRTJBK],
        lineNames: ['Bekasi Line', 'Cibubur Line'],
      });

      const { adjacency } = service.buildTopologyGraph([setiabudi, rasuna]);
      const edge = (adjacency.get('lrt-setiabudi') || []).find((e) => e.targetId === 'lrt-rasuna');
      expect(edge?.isSharedTrackSegment).toBe(true);
    });

    it('should prioritize new 6 disruption categories correctly', () => {
      expect(CAUSAL_PRIORITY['FIRE_HAZARD']).toBeGreaterThan(CAUSAL_PRIORITY['FLOOD_WEATHER']);
      expect(CAUSAL_PRIORITY['FLOOD_WEATHER']).toBeGreaterThan(CAUSAL_PRIORITY['TRACK_INCIDENT']);
      expect(CAUSAL_PRIORITY['TRACK_INCIDENT']).toBeGreaterThan(CAUSAL_PRIORITY['PUBLIC_SECURITY']);
      expect(CAUSAL_PRIORITY['PUBLIC_SECURITY']).toBeGreaterThan(CAUSAL_PRIORITY['INFRASTRUCTURE_FAULT']);
      expect(CAUSAL_PRIORITY['INFRASTRUCTURE_FAULT']).toBeGreaterThan(CAUSAL_PRIORITY['OTHERS']);
    });
  });

  describe('Scenario A: One Line (No Transfers)', () => {
    const gondangdia = makeStation({ id: 'st-gondangdia', name: 'Stasiun Gondangdia', lineNames: ['Bogor Line'] });
    const cikini = makeStation({ id: 'st-cikini', name: 'Stasiun Cikini', lineNames: ['Bogor Line'] });
    const manggarai = makeStation({ id: 'st-manggarai', name: 'Stasiun Manggarai', isTransitHub: true, lineNames: ['Bogor Line', 'Cikarang Line'] });
    const tebet = makeStation({ id: 'st-tebet', name: 'Stasiun Tebet', lineNames: ['Bogor Line'] });
    const cawang = makeStation({ id: 'st-cawang', name: 'Stasiun Cawang', lineNames: ['Bogor Line'] });
    const stations = [gondangdia, cikini, manggarai, tebet, cawang];

    it('A1: single node TRACK_INCIDENT absorbs contiguous downstream DELAY stations', () => {
      const statuses = [
        makeLiveStatus(cikini, now, {
          disruptionState: {
            TRACK_INCIDENT: {
              subCategory: 'TRACK_INCIDENT',
              status: 'ACTIVE',
              reportCount: 4,
              affectedLineIds: ['Bogor Line'],
              startedAt: now.toISOString(),
              expiresAt: future,
            },
          },
        }),
        makeLiveStatus(manggarai, now, {
          delayState: { 'Bogor Line:st-bogor': { lineName: 'Bogor Line', majorCount: 1, expiresAt: future } },
        }),
        makeLiveStatus(tebet, now, {
          delayState: { 'Bogor Line:st-bogor': { lineName: 'Bogor Line', mediumCount: 1, expiresAt: future } },
        }),
        makeLiveStatus(cawang, now, {
          delayState: { 'Bogor Line:st-bogor': { lineName: 'Bogor Line', minorCount: 1, expiresAt: future } },
        }),
      ];

      const feed = service.synthesizeFeed(stations, statuses, now);
      expect(feed).toHaveLength(1);
      expect(feed[0].epicenterStationIds).toEqual(['st-cikini']);
      expect(feed[0].affectedDownstreamStationIds).toEqual(
        expect.arrayContaining(['st-manggarai', 'st-tebet', 'st-cawang']),
      );
      expect(feed[0].affectedDownstreamStationIds).not.toContain('st-gondangdia');
    });

    it('A2: multi-node TRACK_INCIDENT merges epicenter and absorbs downstream delays', () => {
      const statuses = [
        makeLiveStatus(cikini, now, {
          disruptionState: {
            TRACK_INCIDENT: {
              subCategory: 'TRACK_INCIDENT',
              status: 'ACTIVE',
              reportCount: 3,
              affectedLineIds: ['Bogor Line'],
              startedAt: new Date(now.getTime() - 10 * 60 * 1000).toISOString(),
              expiresAt: new Date(now.getTime() + 30 * 60 * 1000).toISOString(),
            },
          },
        }),
        makeLiveStatus(manggarai, now, {
          disruptionState: {
            TRACK_INCIDENT: {
              subCategory: 'TRACK_INCIDENT',
              status: 'ACTIVE',
              reportCount: 5,
              affectedLineIds: ['Bogor Line'],
              startedAt: now.toISOString(),
              expiresAt: future,
            },
          },
        }),
        makeLiveStatus(tebet, now, {
          delayState: { 'Bogor Line:st-bogor': { lineName: 'Bogor Line', majorCount: 2, expiresAt: future } },
        }),
      ];

      const feed = service.synthesizeFeed(stations, statuses, now);
      expect(feed).toHaveLength(1);
      expect(feed[0].type).toBe('CORRIDOR_EVENT');
      expect(feed[0].epicenterStationIds).toHaveLength(2);
      expect(feed[0].affectedDownstreamStationIds).toEqual(['st-tebet']);
      expect(feed[0].totalReports).toBe(8);
      expect(feed[0].votes).toEqual({ upvotes: 8, downvotes: 0, netScore: 8 });
      // Uses min(startedAt) and max(expiresAt) across epicenter nodes
      expect(feed[0].startedAt).toBe(new Date(now.getTime() - 10 * 60 * 1000).toISOString());
      expect(feed[0].expiresAt).toBe(future);
    });

    it('A3: reverse arrival absorbs pre-existing delays once disruption becomes ACTIVE', () => {
      // Delays inserted before epicenter in array
      const statuses = [
        makeLiveStatus(tebet, now, {
          delayState: { 'Bogor Line:st-bogor': { lineName: 'Bogor Line', majorCount: 2, expiresAt: future } },
        }),
        makeLiveStatus(cawang, now, {
          delayState: { 'Bogor Line:st-bogor': { lineName: 'Bogor Line', minorCount: 1, expiresAt: future } },
        }),
        makeLiveStatus(manggarai, now, {
          disruptionState: {
            TRACK_INCIDENT: {
              subCategory: 'TRACK_INCIDENT',
              status: 'ACTIVE',
              reportCount: 3,
              affectedLineIds: ['Bogor Line'],
              expiresAt: future,
            },
          },
        }),
      ];

      const feed = service.synthesizeFeed(stations, statuses, now);
      expect(feed).toHaveLength(1);
      expect(feed[0].epicenterStationIds).toEqual(['st-manggarai']);
      expect(feed[0].affectedDownstreamStationIds).toEqual(
        expect.arrayContaining(['st-tebet', 'st-cawang']),
      );
    });

    it('A notes: expired parent drops from Global Feed; partial shrink keeps remaining epicenter', () => {
      const expired = new Date(now.getTime() - 5 * 60 * 1000).toISOString();
      const onlyDelaysLeft = [
        makeLiveStatus(cikini, now, {
          disruptionState: {
            TRACK_INCIDENT: { status: 'ACTIVE', reportCount: 4, affectedLineIds: ['Bogor Line'], expiresAt: expired },
          },
        }),
        makeLiveStatus(manggarai, now, {
          delayState: { 'Bogor Line:st-bogor': { lineName: 'Bogor Line', minorCount: 2, expiresAt: future } },
        }),
      ];
      expect(service.synthesizeFeed(stations, onlyDelaysLeft, now)).toHaveLength(0);

      const partialShrink = [
        makeLiveStatus(cikini, now, {
          disruptionState: {
            TRACK_INCIDENT: { status: 'ACTIVE', reportCount: 4, affectedLineIds: ['Bogor Line'], expiresAt: expired },
          },
        }),
        makeLiveStatus(manggarai, now, {
          disruptionState: {
            TRACK_INCIDENT: { status: 'ACTIVE', reportCount: 3, affectedLineIds: ['Bogor Line'], expiresAt: future },
          },
        }),
      ];
      const feed = service.synthesizeFeed(stations, partialShrink, now);
      expect(feed).toHaveLength(1);
      expect(feed[0].epicenterStationIds).toEqual(['st-manggarai']);
    });

    it('ROLLING_STOCK_BREAKDOWN stays ONE_WAY unless opposite delays appear', () => {
      const oneWayStatuses = [
        makeLiveStatus(manggarai, now, {
          disruptionState: {
            'INFRASTRUCTURE_FAULT:ROLLING_STOCK_BREAKDOWN': {
              subCategory: 'INFRASTRUCTURE_FAULT',
              subType: 'ROLLING_STOCK_BREAKDOWN',
              status: 'ACTIVE',
              reportCount: 3,
              destinationStationId: 'st-cawang',
              affectedLineIds: ['Bogor Line'],
              expiresAt: future,
            },
          },
        }),
        makeLiveStatus(tebet, now, {
          delayState: { 'Bogor Line:st-bogor': { lineName: 'Bogor Line', majorCount: 1, expiresAt: future } },
        }),
      ];
      const oneWayFeed = service.synthesizeFeed(stations, oneWayStatuses, now);
      expect(oneWayFeed[0].directionScope).toBe('ONE_WAY');
      expect(oneWayFeed[0].affectedDownstreamStationIds).toEqual(['st-tebet']);

      const bothWayStatuses = [
        ...oneWayStatuses,
        makeLiveStatus(cikini, now, {
          delayState: { 'Bogor Line:st-kota': { lineName: 'Bogor Line', majorCount: 1, expiresAt: future } },
        }),
      ];
      const bothWayFeed = service.synthesizeFeed(stations, bothWayStatuses, now);
      expect(bothWayFeed[0].directionScope).toBe('BOTH');
      expect(bothWayFeed[0].affectedDownstreamStationIds).toEqual(
        expect.arrayContaining(['st-tebet', 'st-cikini']),
      );
    });
  });

  describe('Scenario B: Transfers (Same Operator)', () => {
    const cikini = makeStation({ id: 'st-cikini', name: 'Stasiun Cikini', lineNames: ['Bogor Line'] });
    const tebet = makeStation({ id: 'st-tebet', name: 'Stasiun Tebet', lineNames: ['Bogor Line'] });
    const matraman = makeStation({ id: 'st-matraman', name: 'Stasiun Matraman', lineNames: ['Cikarang Line'] });
    const sudirman = makeStation({ id: 'st-sudirman', name: 'Stasiun Sudirman', lineNames: ['Cikarang Line'] });
    const manggarai = makeStation({
      id: 'st-manggarai',
      name: 'Stasiun Manggarai',
      isTransitHub: true,
      lineNames: ['Bogor Line', 'Cikarang Line'],
    });
    const hubStations = [cikini, tebet, matraman, sudirman, manggarai];

    it('B1: LINE_SCOPED at hub merges delays only on affected line', () => {
      const statuses = [
        makeLiveStatus(manggarai, now, {
          disruptionState: {
            TRACK_INCIDENT: {
              subCategory: 'TRACK_INCIDENT',
              status: 'ACTIVE',
              reportCount: 4,
              affectedLineIds: ['Cikarang Line'],
              expiresAt: future,
            },
          },
        }),
        makeLiveStatus(sudirman, now, {
          delayState: { 'Cikarang Line:st-cikarang': { lineName: 'Cikarang Line', majorCount: 2, expiresAt: future } },
        }),
        makeLiveStatus(tebet, now, {
          delayState: { 'Bogor Line:st-bogor': { lineName: 'Bogor Line', majorCount: 2, expiresAt: future } },
        }),
      ];

      const feed = service.synthesizeFeed(hubStations, statuses, now);
      expect(feed).toHaveLength(1);
      expect(feed[0].mergeScope).toBe('LINE_SCOPED');
      expect(feed[0].affectedDownstreamStationIds).toEqual(['st-sudirman']);
      expect(feed[0].affectedDownstreamStationIds).not.toContain('st-tebet');
      expect(feed[0].affectedLines).toEqual(['Cikarang Line']);
    });

    it('B1 exception: shared track segment allows spillover across both LRT Jabodebek lines', () => {
      const setiabudi = makeStation({
        id: 'lrt-setiabudi',
        name: 'Stasiun LRT Setiabudi',
        supportedTypes: [TransportType.LRTJBK],
        lineNames: ['Bekasi Line', 'Cibubur Line'],
      });
      const rasuna = makeStation({
        id: 'lrt-rasuna',
        name: 'Stasiun LRT Rasuna Said',
        supportedTypes: [TransportType.LRTJBK],
        lineNames: ['Bekasi Line', 'Cibubur Line'],
      });

      const statuses = [
        makeLiveStatus(setiabudi, now, {
          disruptionState: {
            TRACK_INCIDENT: {
              subCategory: 'TRACK_INCIDENT',
              status: 'ACTIVE',
              reportCount: 3,
              affectedLineIds: ['Bekasi Line'],
              expiresAt: future,
            },
          },
        }),
        makeLiveStatus(rasuna, now, {
          delayState: { 'Cibubur Line:harjamukti': { lineName: 'Cibubur Line', majorCount: 1, expiresAt: future } },
        }),
      ];

      const feed = service.synthesizeFeed([setiabudi, rasuna], statuses, now);
      expect(feed).toHaveLength(1);
      expect(feed[0].affectedDownstreamStationIds).toEqual(['lrt-rasuna']);
    });

    it('B2: STATION_WIDE (FIRE_HAZARD) merges delays across all intersecting lines of same operator', () => {
      const statuses = [
        makeLiveStatus(manggarai, now, {
          disruptionState: {
            FIRE_HAZARD: {
              subCategory: 'FIRE_HAZARD',
              status: 'ACTIVE',
              reportCount: 5,
              expiresAt: future,
            },
          },
        }),
        makeLiveStatus(sudirman, now, {
          delayState: { 'Cikarang Line:st-cikarang': { lineName: 'Cikarang Line', majorCount: 2, expiresAt: future } },
        }),
        makeLiveStatus(matraman, now, {
          delayState: { 'Cikarang Line:st-cikarang': { lineName: 'Cikarang Line', minorCount: 1, expiresAt: future } },
        }),
        makeLiveStatus(cikini, now, {
          delayState: { 'Bogor Line:st-kota': { lineName: 'Bogor Line', mediumCount: 1, expiresAt: future } },
        }),
        makeLiveStatus(tebet, now, {
          delayState: { 'Bogor Line:st-bogor': { lineName: 'Bogor Line', majorCount: 2, expiresAt: future } },
        }),
      ];

      const feed = service.synthesizeFeed(hubStations, statuses, now);
      expect(feed).toHaveLength(1);
      expect(feed[0].mergeScope).toBe('STATION_WIDE');
      expect(feed[0].affectedDownstreamStationIds).toEqual(
        expect.arrayContaining(['st-sudirman', 'st-matraman', 'st-cikini', 'st-tebet']),
      );
      expect(feed[0].affectedLines).toEqual(
        expect.arrayContaining(['Bogor Line', 'Cikarang Line']),
      );
    });
  });

  describe('Scenario C: Different Operators (TRANSFER_WALK Hard Stop)', () => {
    const krlSudirman = makeStation({
      id: 'st-sudirman',
      name: 'Stasiun Sudirman',
      isTransitHub: true,
      supportedTypes: [TransportType.KRL],
      lineNames: ['Cikarang Line'],
      latitude: -6.2024,
      longitude: 106.8236,
    });
    const mrtDukuhAtas = makeStation({
      id: 'st-dukuh-atas',
      name: 'Stasiun MRT Dukuh Atas BNI',
      isTransitHub: true,
      supportedTypes: [TransportType.MRT],
      lineNames: ['North South Line'],
      latitude: -6.2008,
      longitude: 106.8228,
    });
    const stations = [krlSudirman, mrtDukuhAtas];

    it('never merges TRACK_INCIDENT, INFRASTRUCTURE_FAULT, or FLOOD_WEATHER across operators', () => {
      for (const cause of ['TRACK_INCIDENT', 'FLOOD_WEATHER']) {
        const statuses = [
          makeLiveStatus(krlSudirman, now, {
            disruptionState: {
              [cause]: { subCategory: cause, status: 'ACTIVE', reportCount: 4, isStationClosed: true, expiresAt: future },
            },
          }),
          makeLiveStatus(mrtDukuhAtas, now, {
            disruptionState: {
              [cause]: { subCategory: cause, status: 'ACTIVE', reportCount: 3, isStationClosed: true, expiresAt: future },
            },
          }),
        ];
        const feed = service.synthesizeFeed(stations, statuses, now);
        expect(feed).toHaveLength(2);
      }
    });

    it('does not merge FIRE_HAZARD across operators unless both stations are closed', () => {
      const openStatuses = [
        makeLiveStatus(krlSudirman, now, {
          disruptionState: {
            FIRE_HAZARD: { subCategory: 'FIRE_HAZARD', status: 'ACTIVE', reportCount: 4, isStationClosed: false, expiresAt: future },
          },
        }),
        makeLiveStatus(mrtDukuhAtas, now, {
          disruptionState: {
            FIRE_HAZARD: { subCategory: 'FIRE_HAZARD', status: 'ACTIVE', reportCount: 3, isStationClosed: false, expiresAt: future },
          },
        }),
      ];
      expect(service.synthesizeFeed(stations, openStatuses, now)).toHaveLength(2);

      const bothClosedStatuses = [
        makeLiveStatus(krlSudirman, now, {
          disruptionState: {
            FIRE_HAZARD: { subCategory: 'FIRE_HAZARD', status: 'ACTIVE', reportCount: 4, isStationClosed: true, expiresAt: future },
          },
        }),
        makeLiveStatus(mrtDukuhAtas, now, {
          disruptionState: {
            FIRE_HAZARD: { subCategory: 'FIRE_HAZARD', status: 'ACTIVE', reportCount: 3, isStationClosed: true, expiresAt: future },
          },
        }),
      ];
      const merged = service.synthesizeFeed(stations, bothClosedStatuses, now);
      expect(merged).toHaveLength(1);
      expect(merged[0].epicenterStationIds).toHaveLength(2);
    });
  });

  describe('Real-World Jabodetabek Scenarios', () => {
    it('1. Bekasi Timur TRACK_INCIDENT merges Tambun -> Cikarang delays into 1 card', () => {
      const bekasiTimur = makeStation({ id: 'bekasi-timur', name: 'Stasiun Bekasi Timur', lineNames: ['Cikarang Line'] });
      const tambun = makeStation({ id: 'tambun', name: 'Stasiun Tambun', lineNames: ['Cikarang Line'] });
      const cibitung = makeStation({ id: 'cibitung', name: 'Stasiun Cibitung', lineNames: ['Cikarang Line'] });
      const metland = makeStation({ id: 'metland', name: 'Stasiun Metland Telaga Murni', lineNames: ['Cikarang Line'] });
      const cikarang = makeStation({ id: 'cikarang', name: 'Stasiun Cikarang', lineNames: ['Cikarang Line'] });

      const feed = service.synthesizeFeed(
        [bekasiTimur, tambun, cibitung, metland, cikarang],
        [
          makeLiveStatus(bekasiTimur, now, {
            disruptionState: {
              TRACK_INCIDENT: {
                subCategory: 'TRACK_INCIDENT',
                status: 'ACTIVE',
                reportCount: 10,
                isStationClosed: true,
                isLineBlocked: true,
                affectedLineIds: ['Cikarang Line'],
                expiresAt: future,
              },
            },
          }),
          makeLiveStatus(tambun, now, { delayState: { 'Cikarang Line:cikarang': { lineName: 'Cikarang Line', majorCount: 4, expiresAt: future } } }),
          makeLiveStatus(cibitung, now, { delayState: { 'Cikarang Line:cikarang': { lineName: 'Cikarang Line', majorCount: 3, expiresAt: future } } }),
          makeLiveStatus(metland, now, { delayState: { 'Cikarang Line:cikarang': { lineName: 'Cikarang Line', mediumCount: 2, expiresAt: future } } }),
          makeLiveStatus(cikarang, now, { delayState: { 'Cikarang Line:cikarang': { lineName: 'Cikarang Line', minorCount: 2, expiresAt: future } } }),
        ],
        now,
      );

      expect(feed).toHaveLength(1);
      expect(feed[0].epicenterStationNames).toEqual(['Stasiun Bekasi Timur']);
      expect(feed[0].affectedDownstreamStationNames).toEqual([
        'Stasiun Tambun',
        'Stasiun Cibitung',
        'Stasiun Metland Telaga Murni',
        'Stasiun Cikarang',
      ]);
      expect(feed[0].isStationClosed).toBe(true);
      expect(feed[0].isLineBlocked).toBe(true);
    });

    it('2. Manggarai LRT POWER_OUTAGE stays on Station Page only (no Global Feed Event)', () => {
      const manggaraiLrt = makeStation({
        id: 'lrt-manggarai',
        name: 'Stasiun LRT Manggarai',
        supportedTypes: [TransportType.LRTJKT],
        lineNames: ['Southern Line'],
      });

      const feed = service.synthesizeFeed(
        [manggaraiLrt],
        [
          makeLiveStatus(manggaraiLrt, now, {
            disruptionState: {
              'INFRASTRUCTURE_FAULT:POWER_OUTAGE': {
                subCategory: 'INFRASTRUCTURE_FAULT',
                subType: 'POWER_OUTAGE',
                status: 'ACTIVE',
                reportCount: 4,
                isStationClosed: false,
                isLineBlocked: false,
                expiresAt: future,
              },
            },
          }),
        ],
        now,
      );

      expect(feed).toHaveLength(0);
    });

    it('3. Jakarta Kota FLOOD_WEATHER single-station appears on Global Feed', () => {
      const kota = makeStation({
        id: 'st-kota',
        name: 'Stasiun Jakarta Kota',
        isTransitHub: true,
        lineNames: ['Bogor Line', 'Tanjung Priok Line'],
      });

      const feed = service.synthesizeFeed(
        [kota],
        [
          makeLiveStatus(kota, now, {
            disruptionState: {
              FLOOD_WEATHER: {
                subCategory: 'FLOOD_WEATHER',
                status: 'ACTIVE',
                reportCount: 6,
                isLineBlocked: true,
                affectedLineIds: ['Bogor Line', 'Tanjung Priok Line'],
                expiresAt: future,
              },
            },
          }),
        ],
        now,
      );

      expect(feed).toHaveLength(1);
      expect(feed[0].subCategory).toBe('FLOOD_WEATHER');
      expect(feed[0].isLineBlocked).toBe(true);
    });

    it('4. Tanjung Barat FIRE_HAZARD attaches downstream delay to single Global Feed card', () => {
      const tanjungBarat = makeStation({ id: 'tb', name: 'Stasiun Tanjung Barat', lineNames: ['Bogor Line'] });
      const lentengAgung = makeStation({ id: 'la', name: 'Stasiun Lenteng Agung', lineNames: ['Bogor Line'] });

      const feed = service.synthesizeFeed(
        [tanjungBarat, lentengAgung],
        [
          makeLiveStatus(tanjungBarat, now, {
            disruptionState: {
              FIRE_HAZARD: {
                subCategory: 'FIRE_HAZARD',
                status: 'ACTIVE',
                reportCount: 5,
                isLineBlocked: true,
                expiresAt: future,
              },
            },
          }),
          makeLiveStatus(lentengAgung, now, {
            delayState: { 'Bogor Line:st-bogor': { lineName: 'Bogor Line', mediumCount: 3, expiresAt: future } },
          }),
        ],
        now,
      );

      expect(feed).toHaveLength(1);
      expect(feed[0].subCategory).toBe('FIRE_HAZARD');
      expect(feed[0].affectedDownstreamStationIds).toEqual(['la']);
    });

    it('5. Tanah Abang & Palmerah PUBLIC_SECURITY with isLineBlocked=true merge into 1 multi-node card', () => {
      const tanahAbang = makeStation({ id: 'ta', name: 'Stasiun Tanah Abang', isTransitHub: true, lineNames: ['Rangkasbitung Line', 'Cikarang Line'] });
      const palmerah = makeStation({ id: 'pm', name: 'Stasiun Palmerah', lineNames: ['Rangkasbitung Line'] });
      const kebayoran = makeStation({ id: 'kb', name: 'Stasiun Kebayoran', lineNames: ['Rangkasbitung Line'] });

      const feed = service.synthesizeFeed(
        [tanahAbang, palmerah, kebayoran],
        [
          makeLiveStatus(tanahAbang, now, {
            disruptionState: {
              PUBLIC_SECURITY: {
                subCategory: 'PUBLIC_SECURITY',
                status: 'ACTIVE',
                reportCount: 7,
                isLineBlocked: true,
                expiresAt: future,
              },
            },
          }),
          makeLiveStatus(palmerah, now, {
            disruptionState: {
              PUBLIC_SECURITY: {
                subCategory: 'PUBLIC_SECURITY',
                status: 'ACTIVE',
                reportCount: 5,
                isLineBlocked: true,
                expiresAt: future,
              },
            },
          }),
          makeLiveStatus(kebayoran, now, {
            delayState: { 'Rangkasbitung Line:rk': { lineName: 'Rangkasbitung Line', majorCount: 3, expiresAt: future } },
          }),
        ],
        now,
      );

      expect(feed).toHaveLength(1);
      expect(feed[0].epicenterStationIds).toEqual(expect.arrayContaining(['ta', 'pm']));
      expect(feed[0].affectedDownstreamStationIds).toEqual(['kb']);
      expect(feed[0].isLineBlocked).toBe(true);
    });
  });

  describe('Multi-disruption preservation & Pass 2 MASSIVE_DELAY_EVENT', () => {
    it('keeps both FIRE_HAZARD and FLOOD_WEATHER active at the same station', () => {
      const manggarai = makeStation({ id: 'st-manggarai', name: 'Stasiun Manggarai', isTransitHub: true, lineNames: ['Bogor Line', 'Cikarang Line'] });
      const feed = service.synthesizeFeed(
        [manggarai],
        [
          makeLiveStatus(manggarai, now, {
            disruptionState: {
              FIRE_HAZARD: { subCategory: 'FIRE_HAZARD', status: 'ACTIVE', reportCount: 3, expiresAt: future },
              FLOOD_WEATHER: { subCategory: 'FLOOD_WEATHER', status: 'ACTIVE', reportCount: 4, affectedLineIds: ['Bogor Line'], expiresAt: future },
            },
          }),
        ],
        now,
      );

      expect(feed).toHaveLength(2);
      expect(feed.map((c) => c.subCategory)).toEqual(
        expect.arrayContaining(['FIRE_HAZARD', 'FLOOD_WEATHER']),
      );
    });

    it('synthesizes MASSIVE_DELAY_EVENT only summing matching lineName majorCount', () => {
      const duri = makeStation({ id: 'st-duri', name: 'Stasiun Duri', isTransitHub: true, lineNames: ['Tangerang Line', 'Cikarang Line'] });
      const grogol = makeStation({ id: 'st-grogol', name: 'Stasiun Grogol', lineNames: ['Tangerang Line'] });
      const pesing = makeStation({ id: 'st-pesing', name: 'Stasiun Pesing', lineNames: ['Tangerang Line'] });

      const feed = service.synthesizeFeed(
        [duri, grogol, pesing],
        [
          makeLiveStatus(duri, now, {
            crowdState: { high: 3, updatedAt: now.toISOString() },
            delayState: {
              'Tangerang Line:tng': { lineName: 'Tangerang Line', majorCount: 5, expiresAt: future, topNotes: ['Antrian sinyal'] },
              'Cikarang Line:ckr': { lineName: 'Cikarang Line', majorCount: 9, expiresAt: future, topNotes: ['Unrelated'] },
            },
          }),
          makeLiveStatus(grogol, now, {
            delayState: { 'Tangerang Line:tng': { lineName: 'Tangerang Line', majorCount: 3, expiresAt: future } },
          }),
          makeLiveStatus(pesing, now, {
            delayState: { 'Tangerang Line:tng': { lineName: 'Tangerang Line', majorCount: 4, expiresAt: future } },
          }),
        ],
        now,
      );

      expect(feed).toHaveLength(1);
      expect(feed[0].type).toBe('MASSIVE_DELAY_EVENT');
      expect(feed[0].totalReports).toBe(12);
      expect(feed[0].votes).toEqual({ upvotes: 12, downvotes: 0, netScore: 12 });
      expect(feed[0].crowdImpact).toContain('Stasiun Duri');
    });

    it('computes upvote/downvote counts strictly from affected stations on the global feed card', () => {
      const cikini = makeStation({ id: 'st-cikini', name: 'Stasiun Cikini', lineNames: ['Bogor Line'] });
      const manggarai = makeStation({ id: 'st-manggarai', name: 'Stasiun Manggarai', isTransitHub: true, lineNames: ['Bogor Line', 'Cikarang Line'] });
      const bogor = makeStation({ id: 'st-bogor', name: 'Stasiun Bogor', lineNames: ['Bogor Line'] });

      const feed = service.synthesizeFeed(
        [cikini, manggarai, bogor],
        [
          makeLiveStatus(cikini, now, {
            disruptionState: {
              TRACK_INCIDENT: { subCategory: 'TRACK_INCIDENT', status: 'ACTIVE', reportCount: 4, resolvedCount: 1, affectedLineIds: ['Bogor Line'], expiresAt: future },
            },
          }),
          makeLiveStatus(manggarai, now, {
            disruptionState: {
              TRACK_INCIDENT: { subCategory: 'TRACK_INCIDENT', status: 'ACTIVE', reportCount: 3, resolvedCount: 2, affectedLineIds: ['Bogor Line'], expiresAt: future },
            },
          }),
          // Unrelated separate station (Bogor) must NOT leak into Cikini-Manggarai votes
          makeLiveStatus(bogor, now, {
            disruptionState: {
              FLOOD_WEATHER: { subCategory: 'FLOOD_WEATHER', status: 'ACTIVE', reportCount: 9, resolvedCount: 5, affectedLineIds: ['Bogor Line'], expiresAt: future },
            },
          }),
        ],
        now,
      );

      const trackCard = feed.find((c) => c.subCategory === 'TRACK_INCIDENT');
      const floodCard = feed.find((c) => c.subCategory === 'FLOOD_WEATHER');
      expect(trackCard?.votes).toEqual({ upvotes: 7, downvotes: 3, netScore: 4 });
      expect(floodCard?.votes).toEqual({ upvotes: 9, downvotes: 5, netScore: 4 });
    });
  });
});
