import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Station } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { TopologyGraph, buildTopologyGraph } from './transit-graph.js';

export interface TopologySnapshot {
  stations: Station[];
  graph: TopologyGraph;
}

/**
 * Caches the static transit station list and directed topology graph in memory.
 * - Warms on module initialization (best-effort; retries lazily if DB is unavailable on boot).
 * - Coalesces concurrent cold-start loads so only one DB query + graph build runs.
 * - Exposes invalidate() for admin station mutations (create / update / delete).
 */
@Injectable()
export class TopologyGraphService implements OnModuleInit {
  private readonly logger = new Logger(TopologyGraphService.name);
  private snapshot: TopologySnapshot | null = null;
  private loadingPromise: Promise<TopologySnapshot> | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.getSnapshot();
    } catch (error) {
      this.logger.warn(
        `Failed to warm topology graph cache on startup; will retry lazily on first request: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async getSnapshot(): Promise<TopologySnapshot> {
    if (this.snapshot) {
      return this.snapshot;
    }
    if (!this.loadingPromise) {
      this.loadingPromise = this.loadSnapshot().finally(() => {
        this.loadingPromise = null;
      });
    }
    return this.loadingPromise;
  }

  async getGraph(): Promise<TopologyGraph> {
    const { graph } = await this.getSnapshot();
    return graph;
  }

  async getStations(): Promise<Station[]> {
    const { stations } = await this.getSnapshot();
    return stations;
  }

  invalidate(): void {
    this.snapshot = null;
    this.loadingPromise = null;
  }

  private async loadSnapshot(): Promise<TopologySnapshot> {
    const stations = await this.prisma.station.findMany();
    const graph = buildTopologyGraph(stations);
    const snapshot: TopologySnapshot = { stations, graph };
    this.snapshot = snapshot;
    return snapshot;
  }
}
