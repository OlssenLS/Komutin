import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { StationsService } from './stations.service.js';
import { TopologyGraphService } from './topology-graph.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { TransportType } from '@prisma/client';

describe('StationsService', () => {
  let service: StationsService;

  const mockStations = [
    {
      id: 'manggarai-1',
      name: 'Stasiun Manggarai',
      isTransitHub: true,
      supportedTypes: [TransportType.KRL],
      lineNames: ['Bogor Line', 'Cikarang Line', 'Airport Rail Link'],
      latitude: -6.2099,
      longitude: 106.8497,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: 'sudirman-2',
      name: 'Stasiun Sudirman',
      isTransitHub: true,
      supportedTypes: [TransportType.KRL],
      lineNames: ['Cikarang Line'],
      latitude: -6.2023,
      longitude: 106.8236,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: 'dukuh-atas-3',
      name: 'Stasiun MRT Dukuh Atas BNI',
      isTransitHub: true,
      supportedTypes: [TransportType.MRT],
      lineNames: ['North-South Line'],
      latitude: -6.2008,
      longitude: 106.8229,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ];

  let mockTx: any;
  const mockPrismaService = {
    station: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    stationLiveStatus: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    disruptionReport: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      groupBy: vi.fn().mockResolvedValue([]),
    },
    user: {
      update: vi.fn().mockResolvedValue({}),
    },
    $transaction: vi.fn((callback) => callback(mockTx)),
  };

  beforeEach(async () => {
    vi.clearAllMocks();

    mockTx = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn().mockResolvedValue([]),
      disruptionReport: {
        findFirst: vi.fn(),
        create: vi.fn().mockResolvedValue({}),
      },
      stationLiveStatus: {
        findUnique: vi.fn(),
        update: vi.fn().mockResolvedValue({}),
      },
      user: {
        update: vi.fn().mockResolvedValue({}),
      },
    };

    const mockTopologyGraphService = {
      invalidate: vi.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        StationsService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: TopologyGraphService, useValue: mockTopologyGraphService },
      ],
    }).compile();

    service = module.get<StationsService>(StationsService);
  });

  describe('calculateHaversineDistanceMeters', () => {
    it('should calculate distance accurately between two known points', () => {
      // Stasiun Manggarai (-6.2099, 106.8497) to nearby point ~200m away (-6.2105, 106.8485)
      const distance = service.calculateHaversineDistanceMeters(
        -6.2099,
        106.8497,
        -6.2105,
        106.8485,
      );
      // Expected around 145-155 meters
      expect(distance).toBeGreaterThan(100);
      expect(distance).toBeLessThan(200);
    });

    it('should return 0 for identical points', () => {
      const distance = service.calculateHaversineDistanceMeters(
        -6.2099,
        106.8497,
        -6.2099,
        106.8497,
      );
      expect(distance).toBe(0);
    });
  });

  describe('findNearby', () => {
    it('should return isWithinStationRadius = true when user is within 500 meters of a station', async () => {
      mockPrismaService.station.findMany.mockResolvedValue(mockStations);

      // Coordinates ~150 meters away from Stasiun Manggarai
      const result = await service.findNearby({
        latitude: -6.2105,
        longitude: 106.8485,
        radius: 500,
      });

      expect(result.isWithinStationRadius).toBe(true);
      expect(result.radiusMeters).toBe(500);
      expect(result.closestStation).toBeDefined();
      expect(result.closestStation?.id).toBe('manggarai-1');
      expect(result.closestStation?.distanceMeters).toBeLessThan(500);
      expect(result.nearbyStations.length).toBeGreaterThanOrEqual(1);
      expect(result.nearbyStations[0].id).toBe('manggarai-1');
    });

    it('should return isWithinStationRadius = false when user is farther than 500 meters', async () => {
      mockPrismaService.station.findMany.mockResolvedValue(mockStations);

      // Coordinates at Monas (-6.1754, 106.8272), which is > 3km away from Manggarai / Sudirman
      const result = await service.findNearby({
        latitude: -6.1754,
        longitude: 106.8272,
        radius: 500,
      });

      expect(result.isWithinStationRadius).toBe(false);
      expect(result.nearbyStations).toEqual([]);
      // closestStation is still returned so the user can see how far away the closest station is
      expect(result.closestStation).toBeDefined();
      expect(result.closestStation?.distanceMeters).toBeGreaterThan(500);
    });

    it('should handle empty stations in database gracefully', async () => {
      mockPrismaService.station.findMany.mockResolvedValue([]);

      const result = await service.findNearby({
        latitude: -6.2099,
        longitude: 106.8497,
      });

      expect(result.isWithinStationRadius).toBe(false);
      expect(result.closestStation).toBeNull();
      expect(result.nearbyStations).toEqual([]);
      expect(result.radiusMeters).toBe(500);
    });
  });

  describe('findAll', () => {
    it('should return all stations', async () => {
      mockPrismaService.station.findMany.mockResolvedValue(mockStations);

      const result = await service.findAll();
      expect(result).toEqual(mockStations);
      expect(mockPrismaService.station.findMany).toHaveBeenCalled();
    });
  });

  describe('findOne', () => {
    it('should return single station if found', async () => {
      mockPrismaService.station.findUnique.mockResolvedValue(mockStations[0]);

      const result = await service.findOne('manggarai-1');
      expect(result.id).toBe('manggarai-1');
      expect(result.name).toBe('Stasiun Manggarai');
    });

    it('should throw NotFoundException if station does not exist', async () => {
      mockPrismaService.station.findUnique.mockResolvedValue(null);

      await expect(service.findOne('invalid-id')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('create', () => {
    it('should create and return station', async () => {
      const newStation = {
        name: 'Stasiun Tanah Abang',
        isTransitHub: true,
        supportedTypes: [TransportType.KRL],
        lineNames: ['Rangkasbitung Line', 'Cikarang Line'],
        latitude: -6.1856,
        longitude: 106.8111,
      };

      mockPrismaService.station.create.mockResolvedValue({
        id: 'tanah-abang-4',
        ...newStation,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const result = await service.create(newStation);
      expect(result.name).toBe('Stasiun Tanah Abang');
      expect(mockPrismaService.station.create).toHaveBeenCalledWith({
        data: {
          name: newStation.name,
          isTransitHub: true,
          supportedTypes: newStation.supportedTypes,
          lineNames: newStation.lineNames,
          latitude: newStation.latitude,
          longitude: newStation.longitude,
        },
      });
    });
  });

  describe('update & remove', () => {
    it('rejects empty update payload', async () => {
      mockPrismaService.station.findUnique.mockResolvedValue(mockStations[0]);
      await expect(service.update('manggarai-1', {})).rejects.toThrow(
        BadRequestException,
      );
    });

    it('updates station and calls invalidate on topology graph cache', async () => {
      const invalidateSpy = vi.spyOn(
        service['topologyGraphService'],
        'invalidate',
      );
      mockPrismaService.station.findUnique.mockResolvedValue(mockStations[0]);
      mockPrismaService.station.update = vi.fn().mockResolvedValue({
        ...mockStations[0],
        name: 'Stasiun Manggarai Baru',
      });

      const updated = await service.update('manggarai-1', {
        name: 'Stasiun Manggarai Baru',
      });

      expect(updated.name).toBe('Stasiun Manggarai Baru');
      expect(invalidateSpy).toHaveBeenCalledTimes(1);
    });

    it('deletes station and calls invalidate on topology graph cache', async () => {
      const invalidateSpy = vi.spyOn(
        service['topologyGraphService'],
        'invalidate',
      );
      mockPrismaService.station.findUnique.mockResolvedValue(mockStations[0]);
      mockPrismaService.station.delete = vi.fn().mockResolvedValue(mockStations[0]);

      const result = await service.remove('manggarai-1');

      expect(result).toEqual({ success: true, id: 'manggarai-1' });
      expect(invalidateSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('getStationStatus', () => {
    it('should compute station live profile, filter expired entries, and calculate crowd level', async () => {
      const now = new Date();
      const futureDate = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      const expiredDate = new Date(Date.now() - 10 * 60 * 1000).toISOString();

      mockPrismaService.station.findUnique.mockResolvedValue({
        ...mockStations[0],
        validDestinations: [],
        liveStatus: {
          stationId: 'manggarai-1',
          crowdState: {
            low: 2,
            medium: 8,
            high: 0,
            very_high: 0,
            updatedAt: now.toISOString(),
          },
          delayState: {
            'krl-bogor:station-bogor': {
              minorCount: 3,
              expiresAt: futureDate,
            },
            'krl-bogor:station-depok': {
              minorCount: 1,
              expiresAt: expiredDate, // Should be filtered out!
            },
          },
          facilityState: {
            ESCALATOR: {
              reportCount: 3,
              status: 'BROKEN',
              lastReportedAt: new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000).toISOString(),
            },
            LIFT: {
              reportCount: 3,
              status: 'BROKEN',
              lastReportedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
            },
          },
          disruptionState: {},
          updatedAt: now,
        },
      });

      const futureObj = new Date(Date.now() + 30 * 60 * 1000);
      mockPrismaService.disruptionReport.groupBy
        .mockResolvedValueOnce([
          { subCategory: 'LOW', _count: { _all: 2 }, _max: { updatedAt: now } },
          { subCategory: 'NORMAL', _count: { _all: 8 }, _max: { updatedAt: now } },
        ])
        .mockResolvedValueOnce([
          {
            lineId: 'krl-bogor',
            destinationStationId: 'station-bogor',
            subCategory: 'MINOR',
            _count: { _all: 3 },
            _max: { expiresAt: futureObj },
          },
        ]);

      const result = await service.getStationStatus('manggarai-1');
      expect(result.station.name).toBe('Stasiun Manggarai');
      expect(result.crowd.currentCrowdLevel).toBe('NORMAL');
      expect(result.crowd.totalVotes).toBe(10);
      expect(result.crowd.isCrowdOverflow).toBe(false);
      expect(result.delays['krl-bogor:station-bogor']).toBeDefined();
      expect(result.delays['krl-bogor:station-bogor'].minorCount).toBe(3);
      expect(result.delays['krl-bogor:station-depok']).toBeUndefined();
      expect(result.facilities['ESCALATOR']).toBeDefined();
      expect(result.facilities['LIFT']).toBeUndefined();
    });

    it('should count only non-expired DELAY reports on a rolling window and hide cleared keys', async () => {
      const futureObj = new Date(Date.now() + 20 * 60 * 1000);
      mockPrismaService.station.findUnique.mockResolvedValue({
        ...mockStations[0],
        validDestinations: [],
        liveStatus: {
          stationId: 'manggarai-1',
          crowdState: {},
          delayState: {
            'Bogor Line:station-bogor': {
              lineName: 'Bogor Line',
              destinationName: 'Stasiun Bogor',
              minorCount: 1,
              mediumCount: 0,
              majorCount: 2, // stale cached count
              resolvedCount: 1,
              topNotes: ['Tertahan'],
              expiresAt: futureObj.toISOString(),
            },
          },
          facilityState: {},
          disruptionState: {},
          updatedAt: new Date(),
        },
      });
      mockPrismaService.disruptionReport.groupBy
        .mockResolvedValueOnce([]) // crowd
        .mockResolvedValueOnce([
          {
            lineId: 'Bogor Line',
            destinationStationId: 'station-bogor',
            subCategory: 'MAJOR',
            _count: { _all: 1 },
            _max: { expiresAt: futureObj },
          },
          {
            // Not present in delayState (cleared by quorum) -> must remain hidden
            lineId: 'Cikarang Line',
            destinationStationId: 'station-bekasi',
            subCategory: 'MAJOR',
            _count: { _all: 2 },
            _max: { expiresAt: futureObj },
          },
        ]);

      const result = await service.getStationStatus('manggarai-1');
      expect(result.delays['Bogor Line:station-bogor'].minorCount).toBe(0);
      expect(result.delays['Bogor Line:station-bogor'].majorCount).toBe(1);
      expect(result.delays['Bogor Line:station-bogor'].resolvedCount).toBe(1);
      expect(result.delays['Cikarang Line:station-bekasi']).toBeUndefined();
    });

    it('should count only non-expired CROWD votes on a rolling window', async () => {
      const latestVoteAt = new Date('2026-12-26T15:00:00.000Z');
      mockPrismaService.station.findUnique.mockResolvedValue({
        ...mockStations[0],
        validDestinations: [],
        liveStatus: {
          stationId: 'manggarai-1',
          // Cached JSON still shows 2 votes (from 2:50pm + 3:00pm)
          crowdState: {
            low: 0,
            medium: 0,
            high: 2,
            very_high: 0,
            updatedAt: latestVoteAt.toISOString(),
          },
          delayState: {},
          facilityState: {},
          disruptionState: {},
          updatedAt: latestVoteAt,
        },
      });
      // At 3:10pm only the 3:00pm vote has expiresAt > now
      mockPrismaService.disruptionReport.groupBy
        .mockResolvedValueOnce([
          { subCategory: 'HIGH', _count: { _all: 1 }, _max: { updatedAt: latestVoteAt } },
        ])
        .mockResolvedValueOnce([]);

      const result = await service.getStationStatus('manggarai-1');
      expect(result.crowd.totalVotes).toBe(1);
      expect(result.crowd.breakdown.high).toBe(1);
      // 1/1 HIGH vote hits the existing >= 80% overflow rule -> VERY_HIGH
      expect(result.crowd.isCrowdOverflow).toBe(true);
      expect(result.crowd.currentCrowdLevel).toBe('VERY_HIGH');
      expect(result.crowd.updatedAt).toBe(latestVoteAt.toISOString());

      const groupByArgs = mockPrismaService.disruptionReport.groupBy.mock.calls[0][0];
      expect(groupByArgs.where).toMatchObject({
        stationId: 'manggarai-1',
        category: 'CROWD',
        status: 'ACTIVE',
        isResolution: false,
        expiresAt: { gt: expect.any(Date) },
      });
    });

    it('should zero out crowdState if updatedAt is older than 15 minutes', async () => {
      const expiredCrowdDate = new Date(Date.now() - 20 * 60 * 1000).toISOString();

      mockPrismaService.station.findUnique.mockResolvedValue({
        ...mockStations[0],
        validDestinations: [],
        liveStatus: {
          stationId: 'manggarai-1',
          crowdState: {
            low: 10,
            medium: 20,
            high: 30,
            very_high: 5,
            updatedAt: expiredCrowdDate,
          },
          delayState: {},
          facilityState: {},
          disruptionState: {},
          updatedAt: new Date(),
        },
      });

      mockPrismaService.disruptionReport.groupBy
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);
      const result = await service.getStationStatus('manggarai-1');
      expect(result.crowd.breakdown.low).toBe(0);
      expect(result.crowd.breakdown.medium).toBe(0);
      expect(result.crowd.breakdown.high).toBe(0);
      expect(result.crowd.breakdown.very_high).toBe(0);
      expect(result.crowd.totalVotes).toBe(0);
      expect(result.crowd.currentCrowdLevel).toBe('NORMAL');
      expect(result.crowd.updatedAt).toBe(expiredCrowdDate);
    });

    it('should return null crowd.updatedAt when no crowd vote exists', async () => {
      mockPrismaService.station.findUnique.mockResolvedValue({
        ...mockStations[0],
        validDestinations: [],
        liveStatus: {
          stationId: 'manggarai-1',
          crowdState: {},
          delayState: {},
          facilityState: {},
          disruptionState: {},
          updatedAt: new Date(),
        },
      });

      mockPrismaService.disruptionReport.groupBy
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);
      const result = await service.getStationStatus('manggarai-1');
      expect(result.crowd.totalVotes).toBe(0);
      expect(result.crowd.updatedAt).toBeNull();
    });
  });

  describe('resolveStationIssue', () => {
    const insideCoords = {
      userLatitude: -6.2099,
      userLongitude: 106.8497,
    };

    it('should reject with 400 when user is farther than 500m from station', async () => {
      mockPrismaService.station.findUnique.mockResolvedValue(mockStations[0]);

      await expect(
        service.resolveStationIssue('manggarai-1', 'user-123', {
          category: 'FACILITY' as any,
          targetKey: 'ESCALATOR',
          userLatitude: -6.22,
          userLongitude: 106.86,
        }),
      ).rejects.toThrow(/outside the required 500m radius/);
      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
    });

    it('should throw 400 when attempting to resolve CROWD category', async () => {
      mockPrismaService.station.findUnique.mockResolvedValue(mockStations[0]);

      await expect(
        service.resolveStationIssue('manggarai-1', 'user-123', {
          category: 'CROWD' as any,
          targetKey: 'HIGH',
          ...insideCoords,
        }),
      ).rejects.toThrow(/CROWD reports cannot be resolved/);
    });

    it('should throw 404 when target issue is not active', async () => {
      mockPrismaService.station.findUnique.mockResolvedValue(mockStations[0]);
      mockTx.$queryRaw.mockResolvedValueOnce([
        {
          stationId: 'manggarai-1',
          crowdState: {},
          facilityState: {},
          delayState: {},
          disruptionState: {},
        },
      ]);

      await expect(
        service.resolveStationIssue('manggarai-1', 'user-123', {
          category: 'FACILITY' as any,
          targetKey: 'ESCALATOR',
          ...insideCoords,
        }),
      ).rejects.toThrow(/No active facility issue found/);
      expect(mockTx.$executeRaw).not.toHaveBeenCalled();
    });

    it('should not clear a 1-report issue before reaching 3 resolution votes', async () => {
      mockPrismaService.station.findUnique.mockResolvedValue(mockStations[0]);
      mockTx.$queryRaw.mockResolvedValueOnce([
        {
          stationId: 'manggarai-1',
          crowdState: {},
          facilityState: {
            ESCALATOR: {
              reportCount: 1,
              resolvedCount: 0,
              status: 'PENDING_QUORUM',
              lastReportedAt: new Date().toISOString(),
            },
          },
          delayState: {},
          disruptionState: {},
        },
      ]);
      mockTx.disruptionReport.findFirst.mockResolvedValue(null);

      const result = await service.resolveStationIssue('manggarai-1', 'user-123', {
        category: 'FACILITY' as any,
        targetKey: 'ESCALATOR',
        ...insideCoords,
      });

      expect(result.status).toBe('SUCCESS');
      expect(result.action).toBe('VOTED_NORMAL');
      expect(result.cleared).toBe(false);
      expect(mockTx.stationLiveStatus.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            facilityState: expect.objectContaining({
              ESCALATOR: expect.objectContaining({ resolvedCount: 1 }),
            }),
          }),
        }),
      );
    });

    it('should clear active entry only once resolvedCount reaches 3', async () => {
      mockPrismaService.station.findUnique.mockResolvedValue(mockStations[0]);
      mockTx.$queryRaw.mockResolvedValueOnce([
        {
          stationId: 'manggarai-1',
          crowdState: {},
          facilityState: {
            ESCALATOR: {
              reportCount: 2,
              resolvedCount: 2,
              status: 'BROKEN',
              lastReportedAt: new Date().toISOString(),
            },
          },
          delayState: {},
          disruptionState: {},
        },
      ]);
      mockTx.disruptionReport.findFirst.mockResolvedValue(null);

      const result = await service.resolveStationIssue('manggarai-1', 'user-123', {
        category: 'FACILITY' as any,
        targetKey: 'ESCALATOR',
        ...insideCoords,
      });

      expect(result.status).toBe('SUCCESS');
      expect(result.action).toBe('CLEARED');
      expect(result.cleared).toBe(true);
      expect(mockTx.$queryRaw).toHaveBeenCalledTimes(1);
      expect(mockTx.$queryRaw.mock.calls[0][0].join(' ')).toContain('FOR UPDATE');
      expect(mockTx.disruptionReport.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            isResolution: true,
            userLatitude: insideCoords.userLatitude,
            userLongitude: insideCoords.userLongitude,
          }),
        }),
      );
    });

    it('should reject duplicate resolution within active window', async () => {
      mockPrismaService.station.findUnique.mockResolvedValue(mockStations[0]);
      mockTx.$queryRaw.mockResolvedValueOnce([
        {
          stationId: 'manggarai-1',
          crowdState: {},
          facilityState: {
            ESCALATOR: {
              reportCount: 2,
              resolvedCount: 0,
              status: 'BROKEN',
              lastReportedAt: new Date().toISOString(),
            },
          },
          delayState: {},
          disruptionState: {},
        },
      ]);
      mockTx.disruptionReport.findFirst.mockResolvedValue({
        id: 'res-1',
        isResolution: true,
      });

      const result = await service.resolveStationIssue('manggarai-1', 'user-123', {
        category: 'FACILITY' as any,
        targetKey: 'ESCALATOR',
        ...insideCoords,
      });

      expect(result.status).toBe('ALREADY_RESOLVED');
      expect(mockTx.disruptionReport.create).not.toHaveBeenCalled();
    });

    it('should throw 404 when resolving an expired facility issue', async () => {
      mockPrismaService.station.findUnique.mockResolvedValue(mockStations[0]);
      mockTx.$queryRaw.mockResolvedValueOnce([
        {
          stationId: 'manggarai-1',
          crowdState: {},
          facilityState: {
            ESCALATOR: {
              reportCount: 3,
              resolvedCount: 0,
              status: 'BROKEN',
              lastReportedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
            },
          },
          delayState: {},
          disruptionState: {},
        },
      ]);

      await expect(
        service.resolveStationIssue('manggarai-1', 'user-123', {
          category: 'FACILITY' as any,
          targetKey: 'ESCALATOR',
          ...insideCoords,
        }),
      ).rejects.toThrow(/No active facility issue found/);
    });
  });

  describe('findReports (public projection)', () => {
    it('should omit userId, userLatitude, and userLongitude from select', async () => {
      mockPrismaService.station.findUnique.mockResolvedValue(mockStations[0]);
      mockPrismaService.disruptionReport.findMany.mockResolvedValue([]);

      await service.findReports('manggarai-1');

      const args = mockPrismaService.disruptionReport.findMany.mock.calls[0][0];
      expect(args.select).toBeDefined();
      expect(args.select).not.toHaveProperty('userId');
      expect(args.select).not.toHaveProperty('userLatitude');
      expect(args.select).not.toHaveProperty('userLongitude');
    });
  });
});
