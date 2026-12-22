import fs from 'node:fs';
import path from 'node:path';

/**
 * The usage-data id a desktop crash report sends (DOR-5010), read the way the
 * server resolves it (`apps/server/src/lib/identity/telemetry-id.ts`), without ever
 * writing a file. The file names are duplicated here because the desktop app
 * can't import from the server package.
 *
 * @module main/error-reporting/telemetry-id
 */

/** The usage-data id, apart from the install id. */
const TELEMETRY_ID_FILENAME = 'telemetry-id';
/** Present once the server has seeded the usage-data id. */
const TELEMETRY_ID_SEEDED_MARKER = 'telemetry-id.seeded';
/** The install id (the server's `lib/instance-id`), the first seed. */
const INSTANCE_ID_FILENAME = 'telemetry-install-id';

/** One file's trimmed text, or `undefined` when it is missing or empty. */
function readTrimmed(filePath: string): string | undefined {
  try {
    return fs.readFileSync(filePath, 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * The usage-data id: the `telemetry-id` file; else, while it has never been
 * seeded, the install id the server will seed it from; else `undefined`, so
 * the reporter uses an id for this run only and a forgotten id never comes back.
 *
 * @param dorkHome - The data directory.
 */
export function readTelemetryId(dorkHome: string): string | undefined {
  const found = readTrimmed(path.join(dorkHome, TELEMETRY_ID_FILENAME));
  if (found) return found;
  if (fs.existsSync(path.join(dorkHome, TELEMETRY_ID_SEEDED_MARKER))) return undefined;
  return readTrimmed(path.join(dorkHome, INSTANCE_ID_FILENAME));
}
