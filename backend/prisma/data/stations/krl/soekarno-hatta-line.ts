import { TransportType } from '@prisma/client';
import { StationSeedData } from '../types.js';

export const soekarnoHattaLineStations: StationSeedData[] = [
  {
    name: 'Stasiun Bandara Soekarno-Hatta',
    isTransitHub: true,
    supportedTypes: [TransportType.KRL, TransportType.TRANSIT],
    lineNames: ['Soekarno-Hatta Line'],
    latitude: -6.126,
    longitude: 106.6534,
  },
];
