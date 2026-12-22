/**
 * The usage-data id a desktop crash report sends (DOR-5010), read from a real
 * temp data directory the way the server resolves it, never writing a file.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { readTelemetryId } from '../telemetry-id';

function dataDir(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-telemetry-id-'));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}

describe('readTelemetryId', () => {
  it('reads the usage-data id when there is one, never the install id', () => {
    const dir = dataDir({ 'telemetry-install-id': 'install-1', 'telemetry-id': 'usage-1\n' });
    expect(readTelemetryId(dir)).toBe('usage-1');
  });

  it('uses the install id while the usage-data id has never been seeded', () => {
    expect(readTelemetryId(dataDir({ 'telemetry-install-id': 'install-1' }))).toBe('install-1');
  });

  it('a forgotten id that is not remade yet gives no id, so the run uses its own', () => {
    const dir = dataDir({ 'telemetry-install-id': 'install-1', 'telemetry-id.seeded': '' });
    expect(readTelemetryId(dir)).toBeUndefined();
    expect(fs.readdirSync(dir).sort()).toEqual(['telemetry-id.seeded', 'telemetry-install-id']);
  });
});
