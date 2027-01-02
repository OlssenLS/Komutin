import { Test, TestingModule } from '@nestjs/testing';
import { CommuteRouteController } from './commute-route.controller.js';
import { CommuteRouteService } from './commute-route.service.js';

describe('CommuteRouteController', () => {
  let controller: CommuteRouteController;
  const mockService = {
    computeLiveRoute: vi.fn(),
    getPersonalizedFeed: vi.fn(),
    createSavedRoute: vi.fn(),
    getSavedRoutes: vi.fn(),
    updateSavedRoute: vi.fn(),
    deleteSavedRoute: vi.fn(),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [CommuteRouteController],
      providers: [{ provide: CommuteRouteService, useValue: mockService }],
    }).compile();

    controller = module.get<CommuteRouteController>(CommuteRouteController);
  });

  it('delegates computeRoute, CRUD, and personalized feed to CommuteRouteService', async () => {
    const req = { user: { id: 'user-1' } };
    mockService.computeLiveRoute.mockResolvedValue({ estimatedMinutes: 11 });
    mockService.createSavedRoute.mockResolvedValue({ id: 'route-1' });
    mockService.getSavedRoutes.mockResolvedValue([{ id: 'route-1' }]);
    mockService.updateSavedRoute.mockResolvedValue({ id: 'route-1', label: 'Evening' });
    mockService.getPersonalizedFeed.mockResolvedValue({ totalMatchedAlerts: 0 });
    mockService.deleteSavedRoute.mockResolvedValue({ success: true, id: 'route-1' });

    expect(
      await controller.computeRoute({
        originStationId: 'cikini',
        destinationStationId: 'sudirman',
      }),
    ).toEqual({ estimatedMinutes: 11 });
    expect(
      await controller.createSavedRoute(req, {
        originStationId: 'cikini',
        destinationStationId: 'sudirman',
        label: 'Work',
      }),
    ).toEqual({ id: 'route-1' });
    expect(await controller.getSavedRoutes(req)).toEqual([{ id: 'route-1' }]);
    expect(
      await controller.updateSavedRoute(req, 'route-1', { label: 'Evening' }),
    ).toEqual({ id: 'route-1', label: 'Evening' });
    expect(await controller.getPersonalizedFeed(req)).toEqual({
      totalMatchedAlerts: 0,
    });
    expect(await controller.deleteSavedRoute(req, 'route-1')).toEqual({
      success: true,
      id: 'route-1',
    });
  });
});
