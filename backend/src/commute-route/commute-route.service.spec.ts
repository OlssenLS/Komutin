import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Station, TransportType } from '@prisma/client';
import {
  CommuteRouteService,
  computeRouteFromGraph,
  CLOSED_STATION_PENALTY,
  DEFAULT_HOP_MINUTES,
  LINE_BLOCKED_PENALTY,
  SAME_NODE_TRANSFER_PENALTY,
} from './commute-route.service.js';
import { buildTopologyGraph, TopologyGraph } from '../stations/transit-graph.js';
import { TRANSIT_TRACKS } from '../stations/transit-tracks.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ReportsService } from '../reports/reports.service.js';

function makeStation(overrides: Partial<Station> & Pick<Station, 'id' | 'name'>): Station {
  const now = new Date('2026-12-29T12:00:00.000Z');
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

describe('CommuteRouteService & Dijkstra Pathfinder', () => {
  const cikini = makeStation({ id: 'cikini', name: 'Stasiun Cikini', lineNames: ['Bogor Line'], latitude: -6.1985, longitude: 106.8415 });
  const manggarai = makeStation({ id: 'manggarai', name: 'Stasiun Manggarai', isTransitHub: true, supportedTypes: [TransportType.KRL, TransportType.TRANSIT], lineNames: ['Bogor Line', 'Cikarang Line', 'Soekarno-Hatta Line'], latitude: -6.2101, longitude: 106.8499 });
  const sudirman = makeStation({ id: 'sudirman', name: 'Stasiun Sudirman', isTransitHub: true, supportedTypes: [TransportType.KRL, TransportType.TRANSIT], lineNames: ['Cikarang Line'], latitude: -6.2024, longitude: 106.8236 });
  const bniCity = makeStation({ id: 'bni-city', name: 'Stasiun BNI City', isTransitHub: true, supportedTypes: [TransportType.KRL, TransportType.TRANSIT], lineNames: ['Cikarang Line', 'Soekarno-Hatta Line'], latitude: -6.2015, longitude: 106.8195 });
  const tanahAbang = makeStation({ id: 'tanah-abang', name: 'Stasiun Tanah Abang', isTransitHub: true, supportedTypes: [TransportType.KRL, TransportType.TRANSIT], lineNames: ['Cikarang Line', 'Rangkasbitung Line'], latitude: -6.1856, longitude: 106.8111 });
  const duri = makeStation({ id: 'duri', name: 'Stasiun Duri', isTransitHub: true, supportedTypes: [TransportType.KRL, TransportType.TRANSIT], lineNames: ['Cikarang Line', 'Tangerang Line', 'Soekarno-Hatta Line'], latitude: -6.1553, longitude: 106.8012 });
  const tebet = makeStation({ id: 'tebet', name: 'Stasiun Tebet', lineNames: ['Bogor Line'], latitude: -6.2263, longitude: 106.8582 });
  const depok = makeStation({ id: 'depok', name: 'Stasiun Depok', lineNames: ['Bogor Line'], latitude: -6.404, longitude: 106.8172 });
  const citayam = makeStation({ id: 'citayam', name: 'Stasiun Citayam', isTransitHub: true, lineNames: ['Bogor Line'], latitude: -6.4488, longitude: 106.8024 });
  const pondokRajeg = makeStation({ id: 'pondok-rajeg', name: 'Stasiun Pondok Rajeg', lineNames: ['Bogor Line'], latitude: -6.4608, longitude: 106.8242 });
  const cibinong = makeStation({ id: 'cibinong', name: 'Stasiun Cibinong', lineNames: ['Bogor Line'], latitude: -6.4641, longitude: 106.8526 });

  const mrtDukuhAtas = makeStation({
    id: 'mrt-dukuh-atas',
    name: 'Stasiun MRT Dukuh Atas BNI',
    isTransitHub: true,
    supportedTypes: [TransportType.MRT, TransportType.TRANSIT],
    lineNames: ['North South Line'],
    latitude: -6.2008,
    longitude: 106.8228,
  });
  const lrtDukuhAtas = makeStation({
    id: 'lrt-dukuh-atas',
    name: 'Stasiun LRT Dukuh Atas Bank Syariah Indonesia',
    isTransitHub: true,
    supportedTypes: [TransportType.LRTJBK, TransportType.TRANSIT],
    lineNames: ['Bekasi Line', 'Cibubur Line'],
    latitude: -6.2044,
    longitude: 106.8257,
  });
  const lrtSetiabudi = makeStation({
    id: 'lrt-setiabudi',
    name: 'Stasiun LRT Setiabudi',
    supportedTypes: [TransportType.LRTJBK],
    lineNames: ['Bekasi Line', 'Cibubur Line'],
    latitude: -6.2091,
    longitude: 106.8299,
  });

  const graphStations = [
    cikini,
    manggarai,
    sudirman,
    bniCity,
    tanahAbang,
    duri,
    tebet,
    depok,
    citayam,
    pondokRajeg,
    cibinong,
    mrtDukuhAtas,
    lrtDukuhAtas,
    lrtSetiabudi,
  ];

  describe('computeRouteFromGraph', () => {
    it('computes a multi-line transfer route with segmentMinutes and hub transfer penalty', () => {
      const graph = buildTopologyGraph(graphStations);
      const result = computeRouteFromGraph(graph, 'cikini', 'sudirman');

      expect(result.computedStationIds).toEqual(['cikini', 'manggarai', 'sudirman']);
      expect(result.computedLineIds).toEqual(['Bogor Line', 'Cikarang Line']);
      expect(result.transferCount).toBe(1);
      // Cikini->Manggarai (4m) + Manggarai->Sudirman (6m) + 1 same-node transfer (5m) = 15m
      expect(result.segments[1].minutes).toBe(4);
      expect(result.segments[2].minutes).toBe(6 + SAME_NODE_TRANSFER_PENALTY);
      expect(result.estimatedMinutes).toBe(4 + 6 + SAME_NODE_TRANSFER_PENALTY);
      expect(result.totalCost).toBe(4 + 6 + SAME_NODE_TRANSFER_PENALTY);
    });

    it('falls back to DEFAULT_HOP_MINUTES when segmentMinutes is omitted on an edge', () => {
      const customGraph: TopologyGraph = {
        adjacency: new Map([
          [
            'cikini',
            [
              {
                targetId: 'manggarai',
                targetName: manggarai.name,
                edgeType: 'LINE',
                lineName: 'Bogor Line',
              },
            ],
          ],
          ['manggarai', []],
        ]),
        stationById: new Map([
          ['cikini', cikini],
          ['manggarai', manggarai],
        ]),
        stationByName: new Map([
          [cikini.name.toLowerCase(), cikini],
          [manggarai.name.toLowerCase(), manggarai],
        ]),
        stationLineIndices: new Map(),
        sharedSegmentLines: new Map(),
      };

      const result = computeRouteFromGraph(customGraph, 'cikini', 'manggarai');
      expect(result.segments[1].minutes).toBe(DEFAULT_HOP_MINUTES);
      expect(result.estimatedMinutes).toBe(DEFAULT_HOP_MINUTES);
    });

    it('defines valid segmentMinutes matching stationNames.length - 1 on every track', () => {
      for (const track of TRANSIT_TRACKS) {
        expect(track.segmentMinutes.length).toBe(track.stationNames.length - 1);
        for (const minutes of track.segmentMinutes) {
          expect(Number.isInteger(minutes)).toBe(true);
          expect(minutes).toBeGreaterThanOrEqual(2);
          expect(minutes).toBeLessThanOrEqual(12);
        }
      }
    });

    it('uses manual TRANSFER_WALK directly between LRT Dukuh Atas BSI and MRT Dukuh Atas BNI without detouring via Sudirman', () => {
      const graph = buildTopologyGraph(graphStations);
      const result = computeRouteFromGraph(graph, 'lrt-dukuh-atas', 'mrt-dukuh-atas');

      expect(result.computedStationIds).toEqual(['lrt-dukuh-atas', 'mrt-dukuh-atas']);
      expect(result.computedStationIds).not.toContain('sudirman');
      expect(result.transferCount).toBe(1);
      expect(result.segments[1].edgeType).toBe('TRANSFER_WALK');
      expect(result.segments[1].distanceMeters).toBeGreaterThan(400);
    });

    it('reroutes around a STATION_CLOSED intermediate station when an alternate path exists', () => {
      const graph = buildTopologyGraph(graphStations);
      // Manggarai -> Duri normally takes Soekarno-Hatta Line (via BNI City) or Cikarang Line (via Sudirman -> BNI City -> Tanah Abang)
      // Close Sudirman: must take Soekarno-Hatta Line via BNI City directly (avoiding Sudirman!)
      const result = computeRouteFromGraph(
        graph,
        'manggarai',
        'duri',
        new Set(['sudirman']),
      );

      expect(result.computedStationIds).not.toContain('sudirman');
      expect(result.computedStationIds).toContain('bni-city');
      expect(result.usedClosedStationIds).toEqual([]);
    });

    it('applies CLOSED_STATION_PENALTY and reports usedClosedStationIds when no detour exists', () => {
      const graph = buildTopologyGraph(graphStations);
      const result = computeRouteFromGraph(
        graph,
        'cikini',
        'tebet',
        new Set(['manggarai']),
      );

      expect(result.computedStationIds).toEqual(['cikini', 'manggarai', 'tebet']);
      expect(result.usedClosedStationIds).toEqual(['manggarai']);
      expect(result.totalCost).toBeGreaterThanOrEqual(CLOSED_STATION_PENALTY);
    });

    it('charges zero transfer penalty when traveling onto Bogor Line (Nambo) branch via Citayam', () => {
      const graph = buildTopologyGraph(graphStations);
      const result = computeRouteFromGraph(graph, 'depok', 'cibinong');

      expect(result.computedStationIds).toEqual([
        'depok',
        'citayam',
        'pondok-rajeg',
        'cibinong',
      ]);
      expect(result.computedLineIds).toEqual(['Bogor Line']);
      expect(result.transferCount).toBe(0);
      // Depok->Citayam (9m) + Citayam->Pondok Rajeg (5m) + Pondok Rajeg->Cibinong (6m) = 20m
      expect(result.estimatedMinutes).toBe(20);
    });

    it('applies line-scoped LINE_BLOCKED penalty only to the blocked line at a hub', () => {
      const graph = buildTopologyGraph(graphStations);
      const blockedLines = new Map([['manggarai', new Set(['Bogor Line'])]]);

      // Manggarai -> Duri on Soekarno-Hatta Line is unaffected by a Bogor Line block
      const unaffected = computeRouteFromGraph(
        graph,
        'cikini',
        'tebet',
        new Set(),
        new Set(),
        new Map([['manggarai', new Set(['Cikarang Line'])]]),
      );
      expect(unaffected.usedBlockedStationIds).toEqual([]);
      expect(unaffected.totalCost).toBe(unaffected.estimatedMinutes);

      // Cikini -> Tebet on Bogor Line hits the Bogor Line block at Manggarai
      const affected = computeRouteFromGraph(
        graph,
        'cikini',
        'tebet',
        new Set(),
        new Set(),
        blockedLines,
      );
      expect(affected.usedBlockedStationIds).toEqual(['manggarai']);
      expect(affected.totalCost).toBe(
        affected.estimatedMinutes + LINE_BLOCKED_PENALTY,
      );
    });
  });

  describe('CommuteRouteService CRUD & Personalized Feed', () => {
    const mockPrisma = {
      station: {
        findMany: vi.fn().mockResolvedValue(graphStations),
      },
      savedRoute: {
        create: vi.fn(),
        findMany: vi.fn(),
        findFirst: vi.fn(),
        delete: vi.fn(),
      },
    };
    const mockReportsService = {
      getGlobalFeed: vi.fn(),
    };

    let service: CommuteRouteService;

    beforeEach(() => {
      vi.clearAllMocks();
      mockPrisma.station.findMany.mockResolvedValue(graphStations);
      service = new CommuteRouteService(
        mockPrisma as unknown as PrismaService,
        mockReportsService as unknown as ReportsService,
      );
    });

    it('creates a SavedRoute with precomputed stationIds and lineIds', async () => {
      mockPrisma.savedRoute.create.mockImplementation(async ({ data }: any) => ({
        id: 'route-1',
        ...data,
      }));

      const saved = await service.createSavedRoute('user-1', {
        originStationId: 'cikini',
        destinationStationId: 'sudirman',
        label: 'Home to Office',
      });

      expect(saved.computedStationIds).toEqual(['cikini', 'manggarai', 'sudirman']);
      expect(saved.computedLineIds).toEqual(['Bogor Line', 'Cikarang Line']);
      expect(saved.estimatedMinutes).toBe(15);
    });

    it('rejects saving a route with identical origin and destination', async () => {
      await expect(
        service.createSavedRoute('user-1', {
          originStationId: 'cikini',
          destinationStationId: 'cikini',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws NotFoundException when deleting a route not owned by user', async () => {
      mockPrisma.savedRoute.findFirst.mockResolvedValueOnce(null);
      await expect(service.deleteSavedRoute('user-1', 'route-x')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('matches Personalized Feed alerts strictly against computedStationIds', async () => {
      mockPrisma.savedRoute.findMany.mockResolvedValueOnce([
        {
          id: 'route-1',
          userId: 'user-1',
          label: 'Morning Commute',
          originStationId: 'cikini',
          destinationStationId: 'sudirman',
          computedStationIds: ['cikini', 'manggarai', 'sudirman'],
          computedLineIds: ['Bogor Line', 'Cikarang Line'],
          estimatedMinutes: 11,
          originStation: { id: 'cikini', name: 'Stasiun Cikini', lineNames: ['Bogor Line'] },
          destinationStation: { id: 'sudirman', name: 'Stasiun Sudirman', lineNames: ['Cikarang Line'] },
        },
      ]);

      mockReportsService.getGlobalFeed.mockResolvedValueOnce([
        {
          id: 'card-hit',
          stationId: 'manggarai',
          affectedStationIds: ['manggarai', 'tebet'],
          title: 'Track incident at Manggarai',
        },
        {
          id: 'card-miss',
          stationId: 'cibinong',
          affectedStationIds: ['cibinong', 'pondok-rajeg'],
          title: 'Unrelated flood at Cibinong',
        },
      ]);

      const feed = await service.getPersonalizedFeed('user-1');
      expect(feed.totalRoutes).toBe(1);
      expect(feed.totalMatchedAlerts).toBe(1);
      expect(feed.matchedAlerts[0].id).toBe('card-hit');
      expect(feed.matchedAlerts[0].matchedRouteIds).toEqual(['route-1']);
      expect(feed.matchedAlerts[0].matchedRouteLabels).toEqual(['Morning Commute']);
    });

    it('filters LINE_SCOPED Personalized Feed alerts by affectedLines while keeping STATION_WIDE alerts', async () => {
      mockPrisma.savedRoute.findMany.mockResolvedValueOnce([
        {
          id: 'route-1',
          userId: 'user-1',
          label: 'Bogor Ride',
          originStationId: 'cikini',
          destinationStationId: 'tebet',
          computedStationIds: ['cikini', 'manggarai', 'tebet'],
          computedLineIds: ['Bogor Line'],
          estimatedMinutes: 8,
          originStation: { id: 'cikini', name: 'Stasiun Cikini', lineNames: ['Bogor Line'] },
          destinationStation: { id: 'tebet', name: 'Stasiun Tebet', lineNames: ['Bogor Line'] },
        },
      ]);

      mockReportsService.getGlobalFeed.mockResolvedValueOnce([
        {
          id: 'card-other-line',
          stationId: 'manggarai',
          affectedStationIds: ['manggarai', 'sudirman'],
          affectedLines: ['Cikarang Line'],
          mergeScope: 'LINE_SCOPED',
          title: 'Cikarang Line disruption at Manggarai',
        },
        {
          id: 'card-station-wide',
          stationId: 'manggarai',
          affectedStationIds: ['manggarai'],
          affectedLines: ['Cikarang Line'],
          mergeScope: 'STATION_WIDE',
          title: 'Station fire at Manggarai',
        },
        {
          id: 'card-matching-line',
          stationId: 'manggarai',
          affectedStationIds: ['manggarai', 'tebet'],
          affectedLines: ['Bogor Line'],
          mergeScope: 'LINE_SCOPED',
          title: 'Bogor Line disruption at Manggarai',
        },
      ]);

      const feed = await service.getPersonalizedFeed('user-1');
      expect(feed.totalMatchedAlerts).toBe(2);
      expect(feed.matchedAlerts.map((a) => a.id)).toEqual([
        'card-station-wide',
        'card-matching-line',
      ]);
    });

    it('computeLiveRoute scopes LINE_BLOCKED disruptions to affectedLines at hubs', async () => {
      mockReportsService.getGlobalFeed.mockResolvedValueOnce([
        {
          id: 'card-bogor-block',
          stationId: 'manggarai',
          epicenterStationIds: ['manggarai'],
          affectedLines: ['Bogor Line'],
          mergeScope: 'LINE_SCOPED',
          isStationClosed: false,
          isSkippedOrClosed: false,
          isLineBlocked: true,
        },
      ]);

      const result = await service.computeLiveRoute('cikini', 'sudirman');
      expect(result.usedBlockedStationIds).toEqual(['manggarai']);
      expect(result.totalCost).toBe(result.estimatedMinutes + LINE_BLOCKED_PENALTY);

      mockReportsService.getGlobalFeed.mockResolvedValueOnce([
        {
          id: 'card-cikarang-block',
          stationId: 'manggarai',
          epicenterStationIds: ['manggarai'],
          affectedLines: ['Cikarang Line'],
          mergeScope: 'LINE_SCOPED',
          isStationClosed: false,
          isSkippedOrClosed: false,
          isLineBlocked: true,
        },
      ]);

      const bogorOnly = await service.computeLiveRoute('cikini', 'tebet');
      expect(bogorOnly.usedBlockedStationIds).toEqual([]);
      expect(bogorOnly.totalCost).toBe(bogorOnly.estimatedMinutes);
    });
  });
});
