/**
 * The experiments that ship off: `docs.enabled` (DOR-2993), `sessionRelay.enabled`
 * (DOR-2946), `remoteComputers.enabled` (DOR-5164) and `computers.enabled`. Each ships off,
 * an upgrade with no section lands on off, a stored section missing its leaf is healed to
 * off, a person's choice survives a restart, and only a person may make it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
vi.hoisted(() => {
  process.env.DORKOS_VERSION_OVERRIDE = '0.143.0';
});
import { ConfigManager } from '../config-manager.js';
import { findOperatorOnlyPaths } from '../operator/config-write-policy.js';
import { USER_CONFIG_DEFAULTS } from '@dorkos/shared/config-schema';

/** Each flag, with the last release before the one that added it, and whether a leafless section was ever written. */
const FLAGS = [
  { key: 'docs', before: '0.119.0', leafless: false },
  { key: 'publishedPages', before: '0.152.0', leafless: false },
  { key: 'sessionRelay', before: '0.119.0', leafless: true },
  { key: 'remoteComputers', before: '0.142.0', leafless: true },
  // Its own migration (0.114.0) is below the upgrade floor (0.115.0), so no healing to hold.
  { key: 'computers', before: '0.123.0', leafless: false },
] as const;

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

/** A config folder holding `stored`, last migrated at `version`. */
function home(stored: Record<string, unknown>, version: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'experiment-flag-config-'));
  homes.push(dir);
  const migrations = { version };
  writeFileSync(
    join(dir, 'config.json'),
    JSON.stringify({ version: 1, ...stored, __internal__: { migrations } })
  );
  return dir;
}

const onDisk = (dir: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));

describe.each(FLAGS)('$key.enabled', ({ key, before, leafless }) => {
  it('ships off, and an upgrade lands on off, healing a section missing its leaf', () => {
    // Purpose: fails if an experiment shipped or upgraded on, or a leafless section stayed empty.
    expect(USER_CONFIG_DEFAULTS[key]).toEqual({ enabled: false });
    for (const stored of leafless ? [{}, { [key]: {} }] : [{}]) {
      const dir = home(stored, before);
      new ConfigManager(dir);
      expect(onDisk(dir)[key]).toEqual({ enabled: false });
    }
  });

  it('keeps a person’s choice across a restart, and only a person may make it', () => {
    // Purpose: fails if a restart dropped the person's choice, or an agent could turn it on.
    const dir = home({}, before);
    new ConfigManager(dir).set(key, { enabled: true });
    expect(new ConfigManager(dir).get(key).enabled).toBe(true);
    expect(findOperatorOnlyPaths({ [key]: { enabled: true } })).toContain(`${key}.enabled`);
  });
});
