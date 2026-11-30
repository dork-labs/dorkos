/**
 * Removing retired settings across the real `conf`/Ajv seam (DOR-2739; ADR 261006-225605):
 * `ui.autonomyAcknowledgedAt` (the Full-autonomy acknowledgement, 0.102.0) and the per-turn
 * agent caps `rooms.maxPostsPerTurn` and `rooms.maxCanvasOpsPerTurn` (0.113.0).
 *
 * `conf` runs a migration only when its key is `<= projectVersion`, and `SERVER_VERSION`
 * resolves to the dev tree's version, so these bodies run under no default test environment:
 * `DORKOS_VERSION_OVERRIDE` is set before `lib/version.ts` loads. The assertions read the
 * file, because `conf`'s getter re-validates on every access, so a manager assertion can pass
 * with the migration body deleted (DOR-1496).
 */
import { describe, it, expect, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DORKOS_VERSION_OVERRIDE = '0.113.0';
});

import fs from 'fs';
import path from 'path';
import os from 'os';
import { ConfigManager } from '../config-manager.js';
import { SERVER_VERSION } from '../../../lib/version.js';

/** One retired setting: its section, its keys, a release before it, values to drop, and what stays. */
interface Retired {
  readonly section: string;
  readonly keys: readonly string[];
  readonly stored: string;
  readonly values: unknown[][];
  readonly kept: Record<string, unknown>;
}

const RETIRED: readonly Retired[] = [
  {
    section: 'ui',
    keys: ['autonomyAcknowledgedAt'],
    stored: '0.100.0',
    values: [['2026-09-01T10:00:00.000Z'], [null]],
    kept: { theme: 'dark', fullPowerChoice: 'full' },
  },
  {
    section: 'rooms',
    keys: ['maxPostsPerTurn', 'maxCanvasOpsPerTurn'],
    stored: '0.101.0',
    values: [[1, 2]],
    kept: { maxAgentDepth: 12 },
  },
];

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A temp data directory holding one section, last migrated at `stored`. */
function seedUpgradeBoot(section: string, block: Record<string, unknown>, stored: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-retired-keys-migration-'));
  dirs.push(dir);
  const migrations = { version: stored };
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({ version: 1, [section]: block, __internal__: { migrations } })
  );
  return dir;
}

/** That the section on disk lost every retired key and kept the rest. */
function expectRetired(dir: string, section: string, keys: readonly string[], kept: object) {
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf-8'))[section];
  for (const key of keys) expect(onDisk).not.toHaveProperty(key);
  expect(onDisk).toMatchObject(kept);
}

it('really is running both migrations, or none of the rest of this file means anything', () => {
  // Purpose: fails if the version override stopped taking, so no migration below would run.
  expect(SERVER_VERSION).toBe('0.113.0');
});

describe.each(RETIRED)('dropping $section.$keys on an upgrade boot', (retired) => {
  const { section, keys, stored, kept } = retired;

  it.each(retired.values)(
    'removes them, and keeps everything else (%s)',
    (...values: unknown[]) => {
      // Purpose: fails if an upgrade kept a retired setting or dropped a setting beside it.
      const block = { ...kept, ...Object.fromEntries(keys.map((key, i) => [key, values[i]])) };
      const dir = seedUpgradeBoot(section, block, stored);
      const manager = new ConfigManager(dir);
      expectRetired(dir, section, keys, kept);
      expect(manager.validate()).toEqual({ valid: true });
    }
  );

  it('is a no-op for a config that never had them, and idempotent on a second boot', () => {
    // Purpose: fails if the migration broke a config without the setting, or a second boot.
    const dir = seedUpgradeBoot(section, kept, stored);
    new ConfigManager(dir);
    const second = new ConfigManager(dir);
    expectRetired(dir, section, keys, kept);
    expect(second.validate()).toEqual({ valid: true });
  });
});
