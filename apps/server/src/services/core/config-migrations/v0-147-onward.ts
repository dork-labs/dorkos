/**
 * Config migration helpers from `0.147.0` on (`v0-90-onward.ts` is full). The
 * `CONFIG_MIGRATIONS` table in `index.ts` calls them, and `config-manager.ts`
 * re-exports them for the tests.
 *
 * @module services/core/config-migrations/v0-147-onward
 */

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
