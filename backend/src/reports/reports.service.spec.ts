import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { ReportsService } from './reports.service.js';
import { EventMergingService } from './event-merging.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StationsService } from '../stations/stations.service.js';
import { TopologyGraphService } from '../stations/topology-graph.service.js';
import { buildTopologyGraph } from '../stations/transit-graph.js';
import {
  ReportCategory,
  ReportSubCategory,
  ReportStatus,
  TransportType,
  InfrastructureFaultSubType,
} from '@prisma/client';

describe('ReportsService', () => {
  let service: ReportsService;
  let stationsService: StationsService;

  const mockStation = {
    id: 'station-manggarai',
    name: 'Stasiun Manggarai',
    isTransitHub: true,
    supportedTypes: [TransportType.KRL],
    lineNames: ['Bogor Line', 'Cikarang Line'],
    latitude: -6.2099,
    longitude: 106.8497,
    validDestinations: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockReport = {
    id: 'report-123',
    stationId: 'station-manggarai',
    userId: 'user-456',
    category: ReportCategory.DELAY,
    subCategory: ReportSubCategory.MAJOR,
    note: 'Signal fault',
    status: ReportStatus.ACTIVE,
    isSkippedOrClosed: false,
    isResolution: false,
    userLatitude: -6.2099,
    userLongitude: 106.8497,
    expiresAt: new Date(Date.now() + 45 * 60 * 1000),
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  let mockTx: any;
  const mockPrismaService = {
    station: {
      findUnique: vi.fn().mockResolvedValue(mockStation),
      findMany: vi.fn().mockResolvedValue([mockStation]),
    },
    stationLiveStatus: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      upsert: vi.fn(),
    },
    disruptionReport: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      groupBy: vi.fn().mockResolvedValue([]),
    },
    user: {
      update: vi.fn().mockResolvedValue({}),
    },
    $transaction: vi.fn((callback) => callback(mockTx)),
  };

  const mockStationsService = {
    findOne: vi.fn(),
    getStationStatus: vi.fn(),
    calculateHaversineDistanceMeters: vi.fn().mockReturnValue(0),
  };

  beforeEach(async () => {
    vi.clearAllMocks();

    mockTx = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn().mockResolvedValue([
        {
          stationId: 'station-manggarai',
          crowdState: {},
          delayState: {},
          facilityState: {},
          disruptionState: {},
        },
      ]),
      disruptionReport: {
        findFirst: vi.fn(),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue(mockReport),
        update: vi.fn().mockResolvedValue(mockReport),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      stationLiveStatus: {
        findUnique: vi.fn().mockResolvedValue(null),
        upsert: vi.fn().mockResolvedValue({}),
      },
      user: {
        update: vi.fn().mockResolvedValue({}),
      },
    };

    const mockTopologyGraphService = {
      getSnapshot: vi.fn(async () => {
        const stations = await mockPrismaService.station.findMany();
        return {
          stations,
          graph: buildTopologyGraph(stations),
        };
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReportsService,
        EventMergingService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: StationsService, useValue: mockStationsService },
        { provide: TopologyGraphService, useValue: mockTopologyGraphService },
      ],
    }).compile();

    service = module.get<ReportsService>(ReportsService);
    stationsService = module.get<StationsService>(StationsService);
    mockStationsService.findOne.mockResolvedValue(mockStation);
  });

  describe('createReport', () => {
    it('should reject when user is farther than 500m from station', async () => {
      mockStationsService.calculateHaversineDistanceMeters.mockReturnValueOnce(550);

      await expect(
        service.createReport('user-456', {
          stationId: 'station-manggarai',
          category: ReportCategory.CROWD,
          subCategory: ReportSubCategory.HIGH,
          userLatitude: -6.22,
          userLongitude: 106.86,
        }),
      ).rejects.toThrow(/outside the required 500m radius/);
    });

    it('should reject DELAY report without destinationStationId', async () => {
      await expect(
        service.createReport('user-456', {
          stationId: 'station-manggarai',
          category: ReportCategory.DELAY,
          subCategory: ReportSubCategory.MAJOR,
          lineId: 'krl-bogor',
          userLatitude: -6.2099,
          userLongitude: 106.8497,
        }),
      ).rejects.toThrow(/destinationStationId is required/);
    });

    it('should reject DELAY report when destinationStationId is not in validDestinations', async () => {
      mockStationsService.findOne.mockResolvedValueOnce({
        ...mockStation,
        validDestinations: [
          {
            lineName: 'Bogor Line',
            destinationName: 'Stasiun Bogor',
            destinationStationId: 'station-bogor',
          },
        ],
      });

      mockPrismaService.station.findUnique.mockResolvedValueOnce({
        id: 'station-bekasi',
        name: 'Stasiun Bekasi',
      });

      await expect(
        service.createReport('user-456', {
          stationId: 'station-manggarai',
          category: ReportCategory.DELAY,
          subCategory: ReportSubCategory.MAJOR,
          lineName: 'Bogor Line',
          destinationStationId: 'station-bekasi',
          userLatitude: -6.2099,
          userLongitude: 106.8497,
        }),
      ).rejects.toThrow(/is not a valid destination\/terminus/);
    });

    it('should accept DELAY report when destination matches validDestinations structure', async () => {
      mockStationsService.findOne.mockResolvedValueOnce({
        ...mockStation,
        validDestinations: [
          {
            lineName: 'Bogor Line',
            destinationName: 'Stasiun Bogor',
            destinationStationId: 'station-bogor',
          },
        ],
      });

      mockPrismaService.station.findUnique.mockResolvedValueOnce({
        id: 'station-bogor',
        name: 'Stasiun Bogor',
      });

      mockTx.disruptionReport.findFirst.mockResolvedValueOnce(null);

      const result = await service.createReport('user-456', {
        stationId: 'station-manggarai',
        category: ReportCategory.DELAY,
        subCategory: ReportSubCategory.MAJOR,
        lineName: 'Bogor Line',
        destinationStationId: 'station-bogor',
        userLatitude: -6.2099,
        userLongitude: 106.8497,
        note: 'Antrean kereta',
      });

      expect(result.status).toBe('SUCCESS');
    });

    it('should reject invalid subCategory for category', async () => {
      await expect(
        service.createReport('user-456', {
          stationId: 'station-manggarai',
          category: ReportCategory.CROWD,
          subCategory: ReportSubCategory.ESCALATOR, // ESCALATOR belongs to FACILITY!
          userLatitude: -6.2099,
          userLongitude: 106.8497,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should create new report and materialize into StationLiveStatus for DELAY', async () => {
      mockTx.disruptionReport.findFirst.mockResolvedValue(null);

      const result = await service.createReport('user-456', {
        stationId: 'station-manggarai',
        category: ReportCategory.DELAY,
        subCategory: ReportSubCategory.MAJOR,
        lineId: 'krl-bogor',
        destinationStationId: 'station-bogor',
        userLatitude: -6.2099,
        userLongitude: 106.8497,
        note: 'Antrean panjang kereta',
      });

      expect(result.status).toBe('SUCCESS');
      expect(mockTx.disruptionReport.create).toHaveBeenCalled();
      expect(mockTx.stationLiveStatus.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { stationId: 'station-manggarai' },
        }),
      );
    });

    it('should reset stale expired DELAY entry when a new report arrives', async () => {
      mockTx.disruptionReport.findFirst.mockResolvedValue(null);
      mockTx.$queryRaw.mockResolvedValueOnce([
        {
          stationId: 'station-manggarai',
          crowdState: {},
          delayState: {
            'Bogor Line:station-manggarai': {
              lineName: 'Bogor Line',
              lineId: 'Bogor Line',
              destinationStationId: 'station-manggarai',
              destinationName: 'Stasiun Manggarai',
              minorCount: 2,
              mediumCount: 1,
              majorCount: 4,
              resolvedCount: 2,
              topNotes: ['Old delay note'],
              expiresAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
            },
          },
          facilityState: {},
          disruptionState: {},
        },
      ]);

      await service.createReport('user-456', {
        stationId: 'station-manggarai',
        category: ReportCategory.DELAY,
        subCategory: ReportSubCategory.MINOR,
        lineId: 'krl-bogor',
        destinationStationId: 'station-manggarai',
        userLatitude: -6.2099,
        userLongitude: 106.8497,
        note: 'Telat baru',
      });

      // Canonicalized from 'krl-bogor' -> 'Bogor Line' in both audit row and delayState key
      expect(mockTx.disruptionReport.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            lineId: 'Bogor Line',
          }),
        }),
      );
      expect(mockTx.stationLiveStatus.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            delayState: expect.objectContaining({
              'Bogor Line:station-manggarai': expect.objectContaining({
                lineName: 'Bogor Line',
                lineId: 'Bogor Line',
                minorCount: 1,
                mediumCount: 0,
                majorCount: 0,
                resolvedCount: 0,
                topNotes: ['Telat baru'],
              }),
            }),
          }),
        }),
      );
    });

    it('should reset stale expired DISRUPTION entry when a new report arrives', async () => {
      mockTx.disruptionReport.findFirst.mockResolvedValue(null);
      mockTx.$queryRaw.mockResolvedValueOnce([
        {
          stationId: 'station-manggarai',
          crowdState: {},
          delayState: {},
          facilityState: {},
          disruptionState: {
            FLOOD_WEATHER: {
              subCategory: ReportSubCategory.FLOOD_WEATHER,
              reportCount: 4,
              resolvedCount: 2,
              status: 'ACTIVE',
              isSkippedOrClosed: true,
              affectedLineIds: ['Cikarang Line'],
              topNotes: ['Old flood'],
              startedAt: new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString(),
              expiresAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
            },
          },
        },
      ]);

      await service.createReport('user-456', {
        stationId: 'station-manggarai',
        category: ReportCategory.DISRUPTION,
        subCategory: ReportSubCategory.FLOOD_WEATHER,
        lineName: 'krl-bogor',
        userLatitude: -6.2099,
        userLongitude: 106.8497,
        note: 'Genangan baru',
      });

      expect(mockTx.stationLiveStatus.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            disruptionState: expect.objectContaining({
              FLOOD_WEATHER: expect.objectContaining({
                reportCount: 1,
                resolvedCount: 0,
                status: 'PENDING_QUORUM',
                isStationClosed: false,
                isSkippedOrClosed: false,
                isLineBlocked: true,
                directionScope: 'BOTH',
                mergeScope: 'LINE_SCOPED',
                affectedLineIds: ['Bogor Line'],
                topNotes: ['Genangan baru'],
              }),
            }),
          }),
        }),
      );
    });

    it('should reject invalid lineName on DISRUPTION', async () => {
      await expect(
        service.createReport('user-456', {
          stationId: 'station-manggarai',
          category: ReportCategory.DISRUPTION,
          subCategory: ReportSubCategory.TRACK_INCIDENT,
          lineName: 'fake-line',
          userLatitude: -6.2099,
          userLongitude: 106.8497,
        }),
      ).rejects.toThrow(/does not serve line/);
    });

    it('should require subType for INFRASTRUCTURE_FAULT and reject it on other categories', async () => {
      await expect(
        service.createReport('user-456', {
          stationId: 'station-manggarai',
          category: ReportCategory.DISRUPTION,
          subCategory: ReportSubCategory.INFRASTRUCTURE_FAULT,
          userLatitude: -6.2099,
          userLongitude: 106.8497,
        }),
      ).rejects.toThrow(/subType is required/);

      await expect(
        service.createReport('user-456', {
          stationId: 'station-manggarai',
          category: ReportCategory.DISRUPTION,
          subCategory: ReportSubCategory.FLOOD_WEATHER,
          subType: InfrastructureFaultSubType.POWER_OUTAGE,
          userLatitude: -6.2099,
          userLongitude: 106.8497,
        }),
      ).rejects.toThrow(/only allowed when subCategory is INFRASTRUCTURE_FAULT/);
    });

    it('should key INFRASTRUCTURE_FAULT by subType and apply POWER_OUTAGE station-only defaults', async () => {
      mockTx.disruptionReport.findFirst.mockResolvedValue(null);
      mockTx.disruptionReport.create.mockResolvedValueOnce({
        ...mockReport,
        id: 'infra-1',
        category: ReportCategory.DISRUPTION,
        subCategory: ReportSubCategory.INFRASTRUCTURE_FAULT,
        subType: InfrastructureFaultSubType.POWER_OUTAGE,
        isSkippedOrClosed: false,
        isLineBlocked: false,
        status: ReportStatus.PENDING_QUORUM,
      });

      await service.createReport('user-456', {
        stationId: 'station-manggarai',
        category: ReportCategory.DISRUPTION,
        subCategory: ReportSubCategory.INFRASTRUCTURE_FAULT,
        subType: InfrastructureFaultSubType.POWER_OUTAGE,
        userLatitude: -6.2099,
        userLongitude: 106.8497,
        note: 'Lampu dan lift mati',
      });

      expect(mockTx.stationLiveStatus.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            disruptionState: expect.objectContaining({
              'INFRASTRUCTURE_FAULT:POWER_OUTAGE': expect.objectContaining({
                subCategory: ReportSubCategory.INFRASTRUCTURE_FAULT,
                subType: InfrastructureFaultSubType.POWER_OUTAGE,
                directionScope: 'NONE',
                isLineBlocked: false,
                mergeScope: 'NONE',
                isStationClosed: false,
                reportCount: 1,
              }),
            }),
          }),
        }),
      );
    });

    it('should require destinationStationId for ROLLING_STOCK_BREAKDOWN and compute ONE_WAY', async () => {
      await expect(
        service.createReport('user-456', {
          stationId: 'station-manggarai',
          category: ReportCategory.DISRUPTION,
          subCategory: ReportSubCategory.INFRASTRUCTURE_FAULT,
          subType: InfrastructureFaultSubType.ROLLING_STOCK_BREAKDOWN,
          userLatitude: -6.2099,
          userLongitude: 106.8497,
        }),
      ).rejects.toThrow(/destinationStationId is required/);

      mockPrismaService.station.findUnique.mockResolvedValueOnce({
        id: 'station-bogor',
        name: 'Stasiun Bogor',
      });
      mockTx.disruptionReport.findFirst.mockResolvedValue(null);
      mockTx.disruptionReport.create.mockResolvedValueOnce({
        ...mockReport,
        id: 'rsb-1',
        category: ReportCategory.DISRUPTION,
        subCategory: ReportSubCategory.INFRASTRUCTURE_FAULT,
        subType: InfrastructureFaultSubType.ROLLING_STOCK_BREAKDOWN,
        destinationStationId: 'station-bogor',
        isSkippedOrClosed: false,
        status: ReportStatus.PENDING_QUORUM,
      });

      await service.createReport('user-456', {
        stationId: 'station-manggarai',
        category: ReportCategory.DISRUPTION,
        subCategory: ReportSubCategory.INFRASTRUCTURE_FAULT,
        subType: InfrastructureFaultSubType.ROLLING_STOCK_BREAKDOWN,
        destinationStationId: 'station-bogor',
        userLatitude: -6.2099,
        userLongitude: 106.8497,
      });

      expect(mockTx.stationLiveStatus.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            disruptionState: expect.objectContaining({
              'INFRASTRUCTURE_FAULT:ROLLING_STOCK_BREAKDOWN': expect.objectContaining({
                directionScope: 'ONE_WAY',
                isLineBlocked: true,
                mergeScope: 'LINE_SCOPED',
                destinationStationId: 'station-bogor',
              }),
            }),
          }),
        }),
      );
    });

    it('should require 3 votes for isStationClosed on FLOOD_WEATHER (upgrading to STATION_WIDE) and promote PENDING_QUORUM rows to ACTIVE on quorum', async () => {
      const now = new Date();
      const startedAt = new Date(now.getTime() - 30 * 60 * 1000).toISOString();
      const futureExp = new Date(now.getTime() + 90 * 60 * 1000);

      mockTx.disruptionReport.findFirst.mockResolvedValue(null);
      mockTx.disruptionReport.create.mockResolvedValueOnce({
        ...mockReport,
        id: 'dis-3',
        category: ReportCategory.DISRUPTION,
        subCategory: ReportSubCategory.FLOOD_WEATHER,
        isSkippedOrClosed: true,
        isLineBlocked: null,
        status: ReportStatus.PENDING_QUORUM,
      });
      mockTx.$queryRaw.mockResolvedValueOnce([
        {
          stationId: 'station-manggarai',
          crowdState: {},
          delayState: {},
          facilityState: {},
          disruptionState: {
            FLOOD_WEATHER: {
              subCategory: ReportSubCategory.FLOOD_WEATHER,
              reportCount: 2,
              resolvedCount: 0,
              status: 'PENDING_QUORUM',
              isStationClosed: false,
              isSkippedOrClosed: false,
              isLineBlocked: true,
              directionScope: 'BOTH',
              mergeScope: 'LINE_SCOPED',
              affectedLineIds: ['Bogor Line'],
              topNotes: ['Banjir'],
              startedAt,
              expiresAt: futureExp.toISOString(),
            },
          },
        },
      ]);
      // 2 earlier reports + 1 new = 3/3 isStationClosed -> upgrades FLOOD_WEATHER to STATION_WIDE
      mockTx.disruptionReport.findMany.mockResolvedValueOnce([
        {
          id: 'dis-1',
          status: ReportStatus.PENDING_QUORUM,
          isSkippedOrClosed: true,
          isLineBlocked: null,
          expiresAt: futureExp,
          lineId: 'Bogor Line',
          destinationStationId: null,
        },
        {
          id: 'dis-2',
          status: ReportStatus.PENDING_QUORUM,
          isSkippedOrClosed: true,
          isLineBlocked: null,
          expiresAt: futureExp,
          lineId: 'Cikarang Line',
          destinationStationId: null,
        },
      ]);

      const result = await service.createReport('user-456', {
        stationId: 'station-manggarai',
        category: ReportCategory.DISRUPTION,
        subCategory: ReportSubCategory.FLOOD_WEATHER,
        lineName: 'krl-bogor',
        isStationClosed: true,
        userLatitude: -6.2099,
        userLongitude: 106.8497,
      });

      expect(result.report?.status).toBe(ReportStatus.ACTIVE);
      expect(mockTx.disruptionReport.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['dis-1', 'dis-2', 'dis-3'] } },
        data: { status: ReportStatus.ACTIVE },
      });
      expect(mockTx.stationLiveStatus.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            disruptionState: expect.objectContaining({
              FLOOD_WEATHER: expect.objectContaining({
                reportCount: 3,
                status: 'ACTIVE',
                isStationClosed: true,
                isSkippedOrClosed: true,
                isLineBlocked: true,
                mergeScope: 'STATION_WIDE',
                affectedLineIds: ['Bogor Line', 'Cikarang Line'],
              }),
            }),
          }),
        }),
      );
    });

    it('should default PUBLIC_SECURITY isLineBlocked=false and flip to true only after 3 votes', async () => {
      const now = new Date();
      const startedAt = new Date(now.getTime() - 10 * 60 * 1000).toISOString();
      const futureExp = new Date(now.getTime() + 90 * 60 * 1000);

      mockTx.disruptionReport.findFirst.mockResolvedValue(null);
      mockTx.disruptionReport.create.mockResolvedValueOnce({
        ...mockReport,
        id: 'sec-2',
        category: ReportCategory.DISRUPTION,
        subCategory: ReportSubCategory.PUBLIC_SECURITY,
        isSkippedOrClosed: false,
        isLineBlocked: true,
        status: ReportStatus.PENDING_QUORUM,
      });
      mockTx.$queryRaw.mockResolvedValueOnce([
        {
          stationId: 'station-manggarai',
          crowdState: {},
          delayState: {},
          facilityState: {},
          disruptionState: {
            PUBLIC_SECURITY: {
              subCategory: ReportSubCategory.PUBLIC_SECURITY,
              reportCount: 1,
              resolvedCount: 0,
              status: 'PENDING_QUORUM',
              isStationClosed: false,
              isSkippedOrClosed: false,
              isLineBlocked: false,
              directionScope: 'BOTH',
              mergeScope: 'STATION_WIDE',
              affectedLineIds: [],
              topNotes: [],
              startedAt,
              expiresAt: futureExp.toISOString(),
            },
          },
        },
      ]);
      mockTx.disruptionReport.findMany.mockResolvedValueOnce([
        {
          id: 'sec-1',
          status: ReportStatus.PENDING_QUORUM,
          isSkippedOrClosed: false,
          isLineBlocked: true,
          expiresAt: futureExp,
          lineId: null,
          destinationStationId: null,
        },
      ]);

      await service.createReport('user-456', {
        stationId: 'station-manggarai',
        category: ReportCategory.DISRUPTION,
        subCategory: ReportSubCategory.PUBLIC_SECURITY,
        isLineBlocked: true,
        userLatitude: -6.2099,
        userLongitude: 106.8497,
      });

      // Only 2/3 votes have isLineBlocked=true -> stays false until quorum (3)
      expect(mockTx.stationLiveStatus.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            disruptionState: expect.objectContaining({
              PUBLIC_SECURITY: expect.objectContaining({
                reportCount: 2,
                isLineBlocked: false,
                mergeScope: 'STATION_WIDE',
              }),
            }),
          }),
        }),
      );
    });

    it('should return ALREADY_REPORTED for duplicate DELAY within window', async () => {
      mockTx.disruptionReport.findFirst.mockResolvedValue(mockReport);

      const result = await service.createReport('user-456', {
        stationId: 'station-manggarai',
        category: ReportCategory.DELAY,
        subCategory: ReportSubCategory.MAJOR,
        lineId: 'krl-bogor',
        destinationStationId: 'station-bogor',
        userLatitude: -6.2099,
        userLongitude: 106.8497,
      });

      expect(result.status).toBe('ALREADY_REPORTED');
      expect(mockTx.disruptionReport.create).not.toHaveBeenCalled();
    });

    it('should adjust CROWD counters when user changes vote within 15m window', async () => {
      const existingCrowdReport = {
        ...mockReport,
        category: ReportCategory.CROWD,
        subCategory: ReportSubCategory.LOW,
      };
      mockTx.disruptionReport.findFirst.mockResolvedValue(existingCrowdReport);
      mockTx.$queryRaw.mockResolvedValueOnce([
        {
          stationId: 'station-manggarai',
          crowdState: { low: 1, medium: 0, high: 0, very_high: 0 },
          delayState: {},
          facilityState: {},
          disruptionState: {},
        },
      ]);

      const result = await service.createReport('user-456', {
        stationId: 'station-manggarai',
        category: ReportCategory.CROWD,
        subCategory: ReportSubCategory.HIGH,
        userLatitude: -6.2099,
        userLongitude: 106.8497,
      });

      expect(result.status).toBe('SUCCESS');
      expect(result.action).toBe('CROWD_VOTE_UPDATED');
      expect(mockTx.stationLiveStatus.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            crowdState: expect.objectContaining({
              low: 0,
              high: 1,
            }),
          }),
        }),
      );
    });

    it('should flip FACILITY to BROKEN when reportCount reaches 3', async () => {
      mockTx.disruptionReport.findFirst.mockResolvedValue(null);
      mockTx.$queryRaw.mockResolvedValueOnce([
        {
          stationId: 'station-manggarai',
          crowdState: {},
          delayState: {},
          facilityState: {
            ESCALATOR: {
              reportCount: 2,
              status: 'PENDING_QUORUM',
              lastReportedAt: new Date().toISOString(),
            },
          },
          disruptionState: {},
        },
      ]);

      await service.createReport('user-456', {
        stationId: 'station-manggarai',
        category: ReportCategory.FACILITY,
        subCategory: ReportSubCategory.ESCALATOR,
        userLatitude: -6.2099,
        userLongitude: 106.8497,
        note: 'Eskalator peron 3 mati',
      });

      expect(mockTx.stationLiveStatus.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            facilityState: expect.objectContaining({
              ESCALATOR: expect.objectContaining({
                reportCount: 3,
                status: 'BROKEN',
                expiresAt: expect.any(String),
              }),
            }),
          }),
        }),
      );
    });

    it('should reset stale expired FACILITY entry (>7 days) when a new report arrives while keeping 2h cooldown', async () => {
      mockTx.disruptionReport.findFirst.mockResolvedValue(null);
      const before = Date.now();
      mockTx.$queryRaw.mockResolvedValueOnce([
        {
          stationId: 'station-manggarai',
          crowdState: {},
          delayState: {},
          facilityState: {
            ESCALATOR: {
              reportCount: 2,
              resolvedCount: 2,
              status: 'PENDING_QUORUM',
              topNotes: ['Old note'],
              lastReportedAt: new Date(before - 8 * 24 * 60 * 60 * 1000).toISOString(),
            },
          },
          disruptionState: {},
        },
      ]);

      await service.createReport('user-456', {
        stationId: 'station-manggarai',
        category: ReportCategory.FACILITY,
        subCategory: ReportSubCategory.ESCALATOR,
        userLatitude: -6.2099,
        userLongitude: 106.8497,
        note: 'Mati lagi',
      });

      const findFirstWhere = mockTx.disruptionReport.findFirst.mock.calls[0][0].where;
      const cooldownDiffMs = before - new Date(findFirstWhere.createdAt.gte).getTime();
      expect(cooldownDiffMs).toBeGreaterThanOrEqual(2 * 60 * 60 * 1000 - 1000);
      expect(cooldownDiffMs).toBeLessThanOrEqual(2 * 60 * 60 * 1000 + 5000);

      const upsertedFacility =
        mockTx.stationLiveStatus.upsert.mock.calls[0][0].update.facilityState.ESCALATOR;
      const expiryDiffMs = new Date(upsertedFacility.expiresAt).getTime() - before;
      expect(expiryDiffMs).toBeGreaterThanOrEqual(7 * 24 * 60 * 60 * 1000 - 1000);
      expect(expiryDiffMs).toBeLessThanOrEqual(7 * 24 * 60 * 60 * 1000 + 5000);

      expect(mockTx.stationLiveStatus.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            facilityState: expect.objectContaining({
              ESCALATOR: expect.objectContaining({
                reportCount: 1,
                resolvedCount: 0,
                status: 'PENDING_QUORUM',
                topNotes: ['Mati lagi'],
                expiresAt: expect.any(String),
              }),
            }),
          }),
        }),
      );
    });

    it('should ensure row exists and acquire FOR UPDATE lock before reading/writing StationLiveStatus', async () => {
      mockTx.disruptionReport.findFirst.mockResolvedValue(null);

      await service.createReport('user-456', {
        stationId: 'station-manggarai',
        category: ReportCategory.CROWD,
        subCategory: ReportSubCategory.NORMAL,
        userLatitude: -6.2099,
        userLongitude: 106.8497,
      });

      expect(mockTx.$executeRaw).toHaveBeenCalledTimes(1);
      expect(mockTx.$queryRaw).toHaveBeenCalledTimes(1);
      const executeSql = mockTx.$executeRaw.mock.calls[0][0].join(' ');
      const querySql = mockTx.$queryRaw.mock.calls[0][0].join(' ');
      expect(executeSql).toContain('ON CONFLICT ("stationId") DO NOTHING');
      expect(querySql).toContain('FOR UPDATE');
    });
  });

  describe('getGlobalFeed', () => {
    it('should return flattened alert cards for active non-expired disruptions', async () => {
      const futureDate = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      mockPrismaService.stationLiveStatus.findMany.mockResolvedValue([
        {
          stationId: 'station-manggarai',
          station: mockStation,
          updatedAt: new Date(),
          disruptionState: {
            FLOOD_WEATHER: {
              status: 'ACTIVE',
              reportCount: 5,
              expiresAt: futureDate,
              isSkippedOrClosed: true,
              topNote: 'Genangan air',
              affectedLineIds: ['krl-bogor'],
            },
            POWER_SIGNAL: {
              status: 'PENDING_QUORUM', // Should not be in global feed
              reportCount: 1,
              expiresAt: futureDate,
            },
          },
        },
      ]);

      const feed = await service.getGlobalFeed();
      expect(feed.length).toBe(1);
      expect(feed[0]).toMatchObject({
        stationId: 'station-manggarai',
        subCategory: ReportSubCategory.FLOOD_WEATHER,
        status: 'ACTIVE',
        isSkippedOrClosed: true,
        reportCount: 5,
      });
    });

    it('should use rolling non-expired CROWD votes instead of stale crowdState in global feed', async () => {
      const now = new Date();
      const futureDate = new Date(now.getTime() + 60 * 60 * 1000).toISOString();
      mockPrismaService.stationLiveStatus.findMany.mockResolvedValue([
        {
          stationId: 'station-manggarai',
          station: mockStation,
          updatedAt: now,
          // Stale cached high vote (would falsely show crowdImpact if read directly)
          crowdState: { high: 2, updatedAt: now.toISOString() },
          disruptionState: {
            FLOOD_WEATHER: {
              status: 'ACTIVE',
              reportCount: 5,
              expiresAt: futureDate,
            },
          },
        },
      ]);
      // Rolling window query has only 1 active LOW vote (and no active delays)
      mockPrismaService.disruptionReport.groupBy
        .mockResolvedValueOnce([
          {
            stationId: 'station-manggarai',
            subCategory: ReportSubCategory.LOW,
            _count: { _all: 1 },
            _max: { updatedAt: now },
          },
        ])
        .mockResolvedValueOnce([]);

      const feed = await service.getGlobalFeed();
      expect(feed.length).toBe(1);
      expect(feed[0].crowdImpact).toBeNull();
    });

    it('should use rolling non-expired DELAY counts in global feed and skip cleared keys', async () => {
      const now = new Date();
      const futureDate = new Date(now.getTime() + 30 * 60 * 1000);
      const spy = vi.spyOn(service['eventMergingService'], 'synthesizeFeed').mockReturnValue([]);

      mockPrismaService.stationLiveStatus.findMany.mockResolvedValue([
        {
          stationId: 'station-manggarai',
          station: mockStation,
          updatedAt: now,
          crowdState: {},
          delayState: {
            'Bogor Line:st-bogor': {
              lineName: 'Bogor Line',
              destinationName: 'Stasiun Bogor',
              majorCount: 5, // stale cached count
              topNotes: ['Antre'],
              expiresAt: futureDate.toISOString(),
            },
          },
        },
      ]);

      mockPrismaService.disruptionReport.groupBy
        .mockResolvedValueOnce([]) // crowd
        .mockResolvedValueOnce([
          {
            stationId: 'station-manggarai',
            lineId: 'Bogor Line',
            destinationStationId: 'st-bogor',
            subCategory: ReportSubCategory.MAJOR,
            _count: { _all: 2 },
            _max: { expiresAt: futureDate },
          },
          {
            // Cleared from delayState -> must stay excluded
            stationId: 'station-manggarai',
            lineId: 'Cikarang Line',
            destinationStationId: 'st-bekasi',
            subCategory: ReportSubCategory.MAJOR,
            _count: { _all: 4 },
            _max: { expiresAt: futureDate },
          },
        ]);

      await service.getGlobalFeed();

      const passedStatuses = spy.mock.calls[0][1];
      const passedDelays = passedStatuses[0].delayState as Record<string, any>;
      expect(passedDelays['Bogor Line:st-bogor'].majorCount).toBe(2);
      expect(passedDelays['Cikarang Line:st-bekasi']).toBeUndefined();
      spy.mockRestore();
    });
  });

  describe('findAll & findById (public projection)', () => {
    it('findAll should omit userId, userLatitude, and userLongitude from select', async () => {
      mockPrismaService.disruptionReport.findMany.mockResolvedValue([]);

      await service.findAll({ stationId: 'station-manggarai' });

      const args = mockPrismaService.disruptionReport.findMany.mock.calls[0][0];
      expect(args.select).toBeDefined();
      expect(args.select).not.toHaveProperty('userId');
      expect(args.select).not.toHaveProperty('userLatitude');
      expect(args.select).not.toHaveProperty('userLongitude');
    });

    it('findById should omit userId, userLatitude, and userLongitude from select', async () => {
      mockPrismaService.disruptionReport.findUnique.mockResolvedValue({
        id: 'report-123',
        stationId: 'station-manggarai',
      });

      await service.findById('report-123');

      const args = mockPrismaService.disruptionReport.findUnique.mock.calls[0][0];
      expect(args.select).toBeDefined();
      expect(args.select).not.toHaveProperty('userId');
      expect(args.select).not.toHaveProperty('userLatitude');
      expect(args.select).not.toHaveProperty('userLongitude');
    });
  });
});
