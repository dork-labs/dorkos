/**
 * The `'0.145.0'` key records that agent work is kept off the main sign-in
 * (DOR-5190): it writes `runtimes.agentsUseMainSignIn: false` where the stored
 * `runtimes` section lacks it, keeps a value already written, and changes
 * nothing else, across the real `conf`/Ajv seam.
 *
 * `DORKOS_VERSION_OVERRIDE` is set before `lib/version.ts` loads, because a dev
 * tree's own version runs no `0.145.0` body. The assertions read the FILE, not
 * a manager read (DOR-1496).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.hoisted(() => {
  process.env.DORKOS_VERSION_OVERRIDE = '0.145.0';
});

import { ConfigManager } from '../config-manager.js';

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

/** A data directory holding a config from the release before this key. */
function seed(runtimes: Record<string, unknown>): string {
  const home = mkdtempSync(join(tmpdir(), 'main-sign-in-config-'));
  homes.push(home);
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ version: 1, runtimes, __internal__: { migrations: { version: '0.144.0' } } })
  );
  return home;
}

/** The `runtimes` section as it sits on disk. */
function runtimesOnDisk(home: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).runtimes;
}

describe("the '0.145.0' main sign-in migration", () => {
  it('writes the setting off where it is missing, keeping the rest of the section', () => {
    const home = seed({ maxAgentChats: 5 });
    new ConfigManager(home);
    expect(runtimesOnDisk(home)).toMatchObject({ maxAgentChats: 5, agentsUseMainSignIn: false });
  });

  it('keeps a value a person already wrote', () => {
    const home = seed({ agentsUseMainSignIn: true });
    new ConfigManager(home);
    expect(runtimesOnDisk(home).agentsUseMainSignIn).toBe(true);
  });
});
