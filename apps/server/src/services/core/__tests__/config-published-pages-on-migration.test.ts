/**
 * `publishedPages.enabled` (DOR-5302): published pages ship on from 0.153.2,
 * and the `'0.153.2'` key turns a stored `false`, the old default that 0.152.0
 * wrote into every config, on once (PM guard 1).
 *
 * Each case runs across the real `conf`/Ajv seam: `DORKOS_VERSION_OVERRIDE` is
 * set before `lib/version.ts` loads, because a dev tree's own version runs no
 * `0.153.2` body. The assertions read the FILE, not a manager read (DOR-1496).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { USER_CONFIG_DEFAULTS } from '@dorkos/shared/config-schema';

vi.hoisted(() => {
  process.env.DORKOS_VERSION_OVERRIDE = '0.153.2';
});

import { ConfigManager, turnOnPublishedPages } from '../config-manager.js';
import { findOperatorOnlyPaths } from '../operator/config-write-policy.js';

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

/** A data directory holding `stored`, last migrated at `version`. */
function seed(stored: Record<string, unknown>, version = '0.153.1'): string {
  const home = mkdtempSync(join(tmpdir(), 'published-pages-config-'));
  homes.push(home);
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ version: 1, ...stored, __internal__: { migrations: { version } } })
  );
  return home;
}

/** The whole config as it sits on disk. */
function onDisk(home: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
}

describe("the '0.153.2' published pages migration", () => {
  it('ships on: a fresh default is on', () => {
    // Purpose: fails if the schema default stayed off at either level.
    expect(USER_CONFIG_DEFAULTS.publishedPages).toEqual({ enabled: true });
  });

  it('turns a stored false on', () => {
    // Purpose: fails if an install upgraded from 0.153.1 stayed off.
    const home = seed({ publishedPages: { enabled: false } });
    new ConfigManager(home);
    expect(onDisk(home).publishedPages).toEqual({ enabled: true });
  });

  it('keeps a stored true on', () => {
    // Purpose: fails if the key rewrote a person's on.
    const home = seed({ publishedPages: { enabled: true } });
    new ConfigManager(home);
    expect(onDisk(home).publishedPages).toEqual({ enabled: true });
  });

  it('gives a config with nothing stored the new default', () => {
    // Purpose: fails if an install from before 0.152.0 (no section) lands off.
    const home = seed({}, '0.151.0');
    new ConfigManager(home);
    expect(onDisk(home).publishedPages).toEqual({ enabled: true });
  });

  it('changes nothing on a second run', () => {
    // Purpose: fails if the key is not idempotent, run twice in place or across a restart.
    let stored: Record<string, unknown> = { publishedPages: { enabled: false }, other: 1 };
    const store = {
      get: (key: string) => stored[key],
      set: (key: string, value: unknown) => void (stored = { ...stored, [key]: value }),
    };
    turnOnPublishedPages(store);
    const once = structuredClone(stored);
    expect(once).toEqual({ publishedPages: { enabled: true }, other: 1 });
    turnOnPublishedPages(store);
    expect(stored).toEqual(once);

    const home = seed({ publishedPages: { enabled: false } });
    new ConfigManager(home);
    const first = onDisk(home);
    new ConfigManager(home);
    expect(onDisk(home)).toEqual(first);
  });

  it('keeps off a person who turns it off after 0.153.2, on the next start', () => {
    // Purpose: fails if the key ran again and overrode a later choice.
    const home = seed({ publishedPages: { enabled: false } });
    new ConfigManager(home).set('publishedPages', { enabled: false });
    expect(new ConfigManager(home).get('publishedPages').enabled).toBe(false);
    expect(onDisk(home).publishedPages).toEqual({ enabled: false });
  });

  it('leaves a section that is not an object to the schema', () => {
    // Purpose: fails if a hand-written section crashed or was turned into something else.
    for (const section of [null, 'yes', [true]]) {
      let stored: Record<string, unknown> = { publishedPages: section };
      turnOnPublishedPages({
        get: (key) => stored[key],
        set: (key, value) => void (stored = { ...stored, [key]: value }),
      });
      expect(stored.publishedPages).toEqual(section);
    }
  });

  it('stays a setting only a person may raise', () => {
    // Purpose: fails if the setting stopped being operator-only to raise.
    expect(findOperatorOnlyPaths({ publishedPages: { enabled: true } })).toContain(
      'publishedPages.enabled'
    );
  });
});
