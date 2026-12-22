/**
 * Keeps the local count of telemetry payloads the registry check dropped
 * (DOR-5655), in `telemetry-drops.json` in the data directory, so `dorkos
 * telemetry status` can say something was held back. Names only, never what a
 * payload held. The file never leaves the computer.
 *
 * @module services/telemetry/sink/drop-record
 */
import fs from 'node:fs';
import path from 'node:path';

import {
  TELEMETRY_DROPS_FILENAME,
  addTelemetryDrop,
  parseTelemetryDropRecord,
} from '@dorkos/shared/telemetry-drop-record';
import { setTelemetryDropListener } from '@dorkos/shared/telemetry-registry';

/**
 * Count one dropped payload in `dorkHome`'s record. Never throws: a record
 * that cannot be written only goes uncounted.
 *
 * @param dorkHome - The data directory.
 * @param name - The dropped payload's registry name.
 * @param now - The time of the drop.
 * @internal Exported for testing.
 */
export function recordTelemetryDrop(dorkHome: string, name: string, now = new Date()): void {
  const file = path.join(dorkHome, TELEMETRY_DROPS_FILENAME);
  // Through a fresh temp file and a rename, so a link at the record's name is
  // replaced, never written through.
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    let text: string | null = null;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      // No record yet.
    }
    const next = addTelemetryDrop(parseTelemetryDropRecord(text), name, now);
    fs.writeFileSync(tmp, `${JSON.stringify(next)}\n`, { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(tmp, file);
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // Nothing more to do.
    }
  }
}

/**
 * From now on, count every payload the registry check drops in `dorkHome`.
 *
 * @param dorkHome - The data directory.
 */
export function recordTelemetryDropsIn(dorkHome: string): void {
  setTelemetryDropListener((name) => recordTelemetryDrop(dorkHome, name));
}
