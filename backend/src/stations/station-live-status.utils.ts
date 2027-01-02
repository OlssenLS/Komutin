import { ReportCategory } from '@prisma/client';

/**
 * Per-category report TTL and anti-spam cooldown window in milliseconds.
 */
export const REPORT_TTL_MAP: Record<ReportCategory, number> = {
  [ReportCategory.CROWD]: 15 * 60 * 1000,
  [ReportCategory.DELAY]: 45 * 60 * 1000,
  [ReportCategory.FACILITY]: 2 * 60 * 60 * 1000, // Per-user anti-spam cooldown
  [ReportCategory.DISRUPTION]: 2 * 60 * 60 * 1000,
};

/**
 * Materialized state expiry for broken facility entries (7 days).
 */
export const FACILITY_STATE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Calculates the great-circle distance between two coordinates in meters
 * using the Haversine formula, rounded to 0.1m.
 */
export function calculateHaversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6371000; // Earth radius in meters
  const toRad = (deg: number) => (deg * Math.PI) / 180;

  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const rLat1 = toRad(lat1);
  const rLat2 = toRad(lat2);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return Math.round(R * c * 10) / 10;
}

/**
 * Checks whether a materialized facilityState entry is still active.
 * Falls back to lastReportedAt + FACILITY_STATE_TTL_MS for legacy entries without expiresAt.
 */
export function isFacilityActive(entry: any, now: Date): boolean {
  if (!entry) return false;
  if (entry.expiresAt) {
    return new Date(entry.expiresAt) > now;
  }
  if (entry.lastReportedAt) {
    return (
      now.getTime() - new Date(entry.lastReportedAt).getTime() <=
      FACILITY_STATE_TTL_MS
    );
  }
  return false;
}

/**
 * Mutates a StationLiveStatus JSON map in place to remove expired or malformed entries.
 */
export function pruneExpiredStateEntries(
  state: Record<string, any>,
  now: Date,
  fallbackTtlMs?: number,
): void {
  const nowMs = now.getTime();
  for (const [key, entry] of Object.entries(state)) {
    if (!entry || typeof entry !== 'object') {
      delete state[key];
      continue;
    }
    if (entry.expiresAt) {
      const expiresMs = new Date(entry.expiresAt).getTime();
      if (!Number.isNaN(expiresMs) && expiresMs <= nowMs) {
        delete state[key];
      }
      continue;
    }
    if (fallbackTtlMs && entry.lastReportedAt) {
      const reportedMs = new Date(entry.lastReportedAt).getTime();
      if (!Number.isNaN(reportedMs) && nowMs - reportedMs > fallbackTtlMs) {
        delete state[key];
      }
    }
  }
}

/**
 * Deduplicates non-empty note strings case-insensitively, preserving order, capped at 3.
 */
export function deduplicateNotes(
  notes: (string | null | undefined)[],
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const n of notes) {
    if (!n || !n.trim()) continue;
    const clean = n.trim();
    const lower = clean.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      result.push(clean);
    }
  }
  return result.slice(0, 3);
}

/**
 * Prepends a new note to an existing topNotes list, deduplicated case-insensitively and capped at 3.
 */
export function addTopNote(
  existingNotes: string[] | undefined,
  newNote: string | null | undefined,
): string[] {
  const current = Array.isArray(existingNotes) ? existingNotes : [];
  if (!newNote || !newNote.trim()) {
    return current;
  }
  return deduplicateNotes([newNote, ...current]);
}
