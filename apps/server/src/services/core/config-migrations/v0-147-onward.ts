/**
 * Config migration helpers from `0.147.0` on (`v0-90-onward.ts` is full). The
 * `CONFIG_MIGRATIONS` table in `index.ts` calls them, and `config-manager.ts`
 * re-exports them for the tests.
 *
 * @module services/core/config-migrations/v0-147-onward
 */
import { clampPublishingLimits } from '@dorkos/shared/config-schema';

/**
 * Seed `telemetry.destinations` (DOR-5000) where the stored `telemetry`
 * section lacks it: dorkos.ai stays the built-in destination, as before, and
 * the owner has added none. `telemetry` is a section every stored config
 * already has, so nothing else writes this nested leaf to the file. A block
 * already there is never touched, so an owner's choice not to send to
 * dorkos.ai, or a destination they added, survives.
 *
 * @param store - The config store conf hands each migration.
 */
export function seedTelemetryDestinations(store: {
  get: (key: string) => unknown;
  set: (key: string, value: unknown) => void;
}): void {
  const telemetry = store.get('telemetry');
  if (telemetry === null || typeof telemetry !== 'object' || Array.isArray(telemetry)) return;
  if ('destinations' in telemetry) return;
  store.set('telemetry', { ...telemetry, destinations: { alsoSendToDorkos: true, list: [] } });
}

/**
 * Settle `publishing.limits` (DOR-5405, spec `publish-and-share` §5.7). A new
 * top-level section lands on disk from conf's defaults before any key runs,
 * so this body heals only a hand-written one: a section that is not an object
 * becomes the defaults, and each stored limit is held to the most DorkOS
 * Publish's contract states, or reads as its default when malformed. A limit a
 * person lowered is kept. Running it twice changes nothing.
 *
 * @param store - The config store conf hands each migration.
 */
export function settlePublishingLimits(store: {
  get: (key: string) => unknown;
  set: (key: string, value: unknown) => void;
}): void {
  const section = store.get('publishing');
  const stored =
    section !== null && typeof section === 'object' && !Array.isArray(section)
      ? (section as Record<string, unknown>)
      : {};
  store.set('publishing', { ...stored, limits: clampPublishingLimits(stored.limits) });
}
