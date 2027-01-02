import { Station, TransportType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { TopologyGraphService } from './topology-graph.service.js';

function makeStation(id: string, name: string): Station {
  const now = new Date('2026-12-30T00:00:00.000Z');
  return {
    id,
    name,
    isTransitHub: false,
    supportedTypes: [TransportType.KRL],
    lineNames: ['Bogor Line'],
    latitude: -6.2,
    longitude: 106.85,
    validDestinations: [],
    createdAt: now,
    updatedAt: now,
  };
}

describe('TopologyGraphService', () => {
  const sampleStations = [
    makeStation('cikini', 'Stasiun Cikini'),
    makeStation('manggarai', 'Stasiun Manggarai'),
  ];

  const mockPrisma = {
    station: {
      findMany: vi.fn(),
    },
  };

  let service: TopologyGraphService;

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.station.findMany.mockResolvedValue(sampleStations);
    service = new TopologyGraphService(mockPrisma as unknown as PrismaService);
  });

  it('caches stations and built graph across repeated calls', async () => {
    const first = await service.getSnapshot();
    const second = await service.getSnapshot();

    expect(mockPrisma.station.findMany).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    expect(second.graph).toBe(first.graph);
    expect(await service.getGraph()).toBe(first.graph);
    expect(await service.getStations()).toBe(first.stations);
  });

  it('coalesces concurrent cold-start loads into a single DB query', async () => {
    let resolveQuery!: (rows: Station[]) => void;
    mockPrisma.station.findMany.mockReturnValueOnce(
      new Promise<Station[]>((resolve) => {
        resolveQuery = resolve;
      }),
    );

    const p1 = service.getSnapshot();
    const p2 = service.getSnapshot();
    resolveQuery(sampleStations);

    const [s1, s2] = await Promise.all([p1, p2]);
    expect(mockPrisma.station.findMany).toHaveBeenCalledTimes(1);
    expect(s1).toBe(s2);
  });

  it('reloads fresh stations after invalidate()', async () => {
    const first = await service.getSnapshot();
    expect(mockPrisma.station.findMany).toHaveBeenCalledTimes(1);

    const updatedStations = [
      ...sampleStations,
      makeStation('tebet', 'Stasiun Tebet'),
    ];
    mockPrisma.station.findMany.mockResolvedValueOnce(updatedStations);

    service.invalidate();
    const second = await service.getSnapshot();

    expect(mockPrisma.station.findMany).toHaveBeenCalledTimes(2);
    expect(second).not.toBe(first);
    expect(second.stations).toHaveLength(3);
    expect(second.graph.stationById.has('tebet')).toBe(true);
  });

  it('does not throw during onModuleInit if DB is unavailable and retries lazily', async () => {
    mockPrisma.station.findMany
      .mockRejectedValueOnce(new Error('DB offline'))
      .mockResolvedValueOnce(sampleStations);

    await expect(service.onModuleInit()).resolves.toBeUndefined();

    const snapshot = await service.getSnapshot();
    expect(mockPrisma.station.findMany).toHaveBeenCalledTimes(2);
    expect(snapshot.stations).toHaveLength(2);
  });
});
