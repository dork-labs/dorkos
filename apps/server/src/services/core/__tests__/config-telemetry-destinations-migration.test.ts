/**
 * The `'0.147.0'` key writes `telemetry.destinations` where the stored
 * `telemetry` section lacks it (DOR-5000), never touches one already there,
 * and runs twice to the same file, across the real `conf`/Ajv seam.
 *
 * `DORKOS_VERSION_OVERRIDE` is set before `lib/version.ts` loads, because a dev
 * tree's own version runs no `0.147.0` body. The assertions read the FILE, not
 * a manager read (DOR-1496).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.hoisted(() => {
  process.env.DORKOS_VERSION_OVERRIDE = '0.147.0';
});

import { ConfigManager, seedTelemetryDestinations } from '../config-manager.js';

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

/** A data directory holding a config from the release before this key. */
function seed(telemetry: Record<string, unknown>): string {
  const home = mkdtempSync(join(tmpdir(), 'telemetry-destinations-config-'));
  homes.push(home);
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ version: 1, telemetry, __internal__: { migrations: { version: '0.146.0' } } })
  );
  return home;
}

/** The `telemetry` section as it sits on disk. */
function telemetryOnDisk(home: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).telemetry;
}

describe("the '0.147.0' telemetry destinations migration", () => {
  it('writes dorkos.ai as the built-in destination and no others, keeping every answer', () => {
    const answered = { userHasDecided: true, install: false, heartbeat: true, usage: false };
    const home = seed(answered);
    new ConfigManager(home);
    expect(telemetryOnDisk(home)).toMatchObject({
      ...answered,
      destinations: { alsoSendToDorkos: true, list: [] },
    });
  });

  it('never overrides a block already there', () => {
    const destinations = {
      alsoSendToDorkos: false,
      list: [{ id: 'td_00000000', enabled: true, format: 'dorkos', url: 'https://x.test' }],
    };
    const home = seed({ userHasDecided: true, destinations });
    new ConfigManager(home);
    expect(telemetryOnDisk(home).destinations).toEqual(destinations);
  });

  it('is idempotent', () => {
    let stored: Record<string, unknown> = { telemetry: { usage: false } };
    const store = {
      get: (key: string) => stored[key],
      set: (key: string, value: unknown) => void (stored = { ...stored, [key]: value }),
    };
    seedTelemetryDestinations(store);
    const once = structuredClone(stored);
    seedTelemetryDestinations(store);
    expect(stored).toEqual(once);
  });
});
