import { Prisma } from '@prisma/client';

export interface LockedStationLiveStatus {
  stationId: string;
  crowdState: Record<string, any> | null;
  delayState: Record<string, any> | null;
  facilityState: Record<string, any> | null;
  disruptionState: Record<string, any> | null;
}

/**
 * Acquires a PostgreSQL row-level exclusive lock (SELECT ... FOR UPDATE) on
 * station_live_statuses for the given station inside an active Prisma transaction.
 *
 * When createIfMissing is true, ensures the row exists first using
 * INSERT ... ON CONFLICT DO NOTHING so concurrent first reports cannot bypass
 * the lock or fail with a unique-key error.
 */
export async function lockStationLiveStatus(
  tx: Prisma.TransactionClient,
  stationId: string,
  createIfMissing = false,
): Promise<LockedStationLiveStatus | null> {
  if (createIfMissing) {
    await tx.$executeRaw`
      INSERT INTO "station_live_statuses" (
        "stationId",
        "crowdState",
        "delayState",
        "facilityState",
        "disruptionState",
        "updatedAt"
      )
      VALUES (${stationId}, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, NOW())
      ON CONFLICT ("stationId") DO NOTHING
    `;
  }

  const rows = await tx.$queryRaw<LockedStationLiveStatus[]>`
    SELECT "stationId", "crowdState", "delayState", "facilityState", "disruptionState"
    FROM "station_live_statuses"
    WHERE "stationId" = ${stationId}
    FOR UPDATE
  `;

  return rows[0] ?? null;
}
