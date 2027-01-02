import { Test, TestingModule } from '@nestjs/testing';
import { StationsController } from './stations.controller.js';
import { StationsService } from './stations.service.js';
import { ReportCategory, Role, TransportType } from '@prisma/client';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { RolesGuard } from '../auth/guards/roles.guard.js';
import { ROLES_KEY } from '../auth/decorators/roles.decorator.js';

describe('StationsController', () => {
  let controller: StationsController;

  const mockStationsService = {
    findNearby: vi.fn(),
    findAll: vi.fn(),
    findOne: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    findReports: vi.fn(),
    getStationStatus: vi.fn(),
    resolveStationIssue: vi.fn(),
  };

  beforeEach(async () => {
    vi.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [StationsController],
      providers: [
        {
          provide: StationsService,
          useValue: mockStationsService,
        },
      ],
    }).compile();

    controller = module.get<StationsController>(StationsController);
  });

  describe('findNearby', () => {
    it('should delegate to stationsService.findNearby with dto', async () => {
      const dto = {
        latitude: -6.2099,
        longitude: 106.8497,
        radius: 500,
      };

      const expectedResponse = {
        isWithinStationRadius: true,
        radiusMeters: 500,
        userLocation: { latitude: dto.latitude, longitude: dto.longitude },
        closestStation: {
          id: 'manggarai-1',
          name: 'Stasiun Manggarai',
          isTransitHub: true,
          supportedTypes: [TransportType.KRL],
          lineNames: ['Bogor Line'],
          latitude: -6.2099,
          longitude: 106.8497,
          distanceMeters: 0,
          validDestinations: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        nearbyStations: [],
      };

      mockStationsService.findNearby.mockResolvedValue(expectedResponse);

      const result = await controller.findNearby(dto);
      expect(result).toBe(expectedResponse);
      expect(mockStationsService.findNearby).toHaveBeenCalledWith(dto);
    });
  });

  describe('resolveIssue', () => {
    it('should delegate to stationsService.resolveStationIssue with authenticated user', async () => {
      const mockReq = { user: { id: 'user-1' } };
      const dto = {
        category: ReportCategory.FACILITY,
        targetKey: 'ESCALATOR',
        userLatitude: -6.2099,
        userLongitude: 106.8497,
      };
      const expectedResult = {
        status: 'SUCCESS',
        action: 'CLEARED',
        cleared: true,
        targetKey: 'ESCALATOR',
      };
      mockStationsService.resolveStationIssue.mockResolvedValue(expectedResult);

      const result = await controller.resolveIssue(mockReq, 's-1', dto);
      expect(result).toBe(expectedResult);
      expect(mockStationsService.resolveStationIssue).toHaveBeenCalledWith('s-1', 'user-1', dto);
    });
  });

  describe('findAll', () => {
    it('should delegate to stationsService.findAll', async () => {
      mockStationsService.findAll.mockResolvedValue([]);
      const result = await controller.findAll();
      expect(result).toEqual([]);
      expect(mockStationsService.findAll).toHaveBeenCalled();
    });
  });

  describe('findOne', () => {
    it('should delegate to stationsService.getStationStatus (Option 1 consolidation)', async () => {
      const mockStatus = {
        station: { id: 's-1', name: 'Manggarai' },
        crowd: {},
        delays: {},
        facilities: {},
        disruptions: {},
      };
      mockStationsService.getStationStatus.mockResolvedValue(mockStatus);
      const result = await controller.findOne('s-1');
      expect(result).toBe(mockStatus);
      expect(mockStationsService.getStationStatus).toHaveBeenCalledWith('s-1');
    });
  });

  describe('create', () => {
    it('should be protected by JwtAuthGuard, RolesGuard, and Role.ADMIN', () => {
      const guards = Reflect.getMetadata(
        GUARDS_METADATA,
        StationsController.prototype.create,
      );
      const roles = Reflect.getMetadata(
        ROLES_KEY,
        StationsController.prototype.create,
      );

      expect(guards).toEqual([JwtAuthGuard, RolesGuard]);
      expect(roles).toEqual([Role.ADMIN]);
    });

    it('should delegate to stationsService.create', async () => {
      const dto = {
        name: 'Stasiun Juanda',
        isTransitHub: false,
        supportedTypes: [TransportType.KRL],
        lineNames: ['Bogor Line'],
        latitude: -6.1666,
        longitude: 106.8306,
      };
      mockStationsService.create.mockResolvedValue({ id: 's-2', ...dto });
      const result = await controller.create(dto);
      expect(result).toEqual({ id: 's-2', ...dto });
      expect(mockStationsService.create).toHaveBeenCalledWith(dto);
    });
  });

  describe('update & remove', () => {
    it('protects PATCH and DELETE /stations/:id with JwtAuthGuard, RolesGuard, and Role.ADMIN', () => {
      for (const method of [
        StationsController.prototype.update,
        StationsController.prototype.remove,
      ]) {
        expect(Reflect.getMetadata(GUARDS_METADATA, method)).toEqual([
          JwtAuthGuard,
          RolesGuard,
        ]);
        expect(Reflect.getMetadata(ROLES_KEY, method)).toEqual([Role.ADMIN]);
      }
    });

    it('delegates update and remove to StationsService', async () => {
      mockStationsService.update.mockResolvedValue({ id: 's-1', name: 'Updated' });
      mockStationsService.remove.mockResolvedValue({ success: true, id: 's-1' });

      expect(await controller.update('s-1', { name: 'Updated' })).toEqual({
        id: 's-1',
        name: 'Updated',
      });
      expect(await controller.remove('s-1')).toEqual({ success: true, id: 's-1' });
    });
  });

  describe('findReports', () => {
    it('should delegate to stationsService.findReports', async () => {
      const mockReports = [{ id: 'rep-1', note: 'Crowd' }];
      mockStationsService.findReports.mockResolvedValue(mockReports);

      const result = await controller.findReports('s-1');
      expect(result).toEqual(mockReports);
      expect(mockStationsService.findReports).toHaveBeenCalledWith('s-1');
    });
  });
});
