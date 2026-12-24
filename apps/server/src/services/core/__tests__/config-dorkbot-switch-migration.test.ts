/**
 * The `'0.162.0'` key gives the stored `agents` section its DorkBot switch,
 * `'on'` (spec `send-to-an-agent` §13), keeps a value already there, and runs
 * twice to the same file, across the real `conf`/Ajv seam.
 *
 * `DORKOS_VERSION_OVERRIDE` is set before `lib/version.ts` loads, because a dev
 * tree's own version runs no `0.162.0` body. The assertions read the FILE, not
 * a manager read (DOR-1496).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.hoisted(() => {
  process.env.DORKOS_VERSION_OVERRIDE = '0.162.0';
});

import { ConfigManager } from '../config-manager.js';
import { seedDorkBotSwitch } from '../config-migrations/v0-147-onward.js';

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

/** A data directory holding a config from the release before this key. */
function seed(agents: Record<string, unknown>): string {
  const home = mkdtempSync(join(tmpdir(), 'dorkbot-switch-config-'));
  homes.push(home);
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ version: 1, agents, __internal__: { migrations: { version: '0.161.0' } } })
  );
  return home;
}

/** The `agents` section as it sits on disk. */
function agentsOnDisk(home: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).agents;
}

describe("the '0.162.0' DorkBot switch", () => {
  it('turns DorkBot on for an install that upgrades, keeping its other agent settings', () => {
    const home = seed({ defaultDirectory: '/made/up/agents', defaultAgent: 'scout' });
    new ConfigManager(home);
    expect(agentsOnDisk(home)).toEqual({
      defaultDirectory: '/made/up/agents',
      defaultAgent: 'scout',
      dorkBot: 'on',
    });
  });

  it('keeps an off written before the upgrade', () => {
    const home = seed({
      defaultDirectory: '/made/up/agents',
      defaultAgent: 'scout',
      dorkBot: 'off',
    });
    new ConfigManager(home);
    expect(agentsOnDisk(home).dorkBot).toBe('off');
  });

  it('is idempotent', () => {
    let stored: Record<string, unknown> = { agents: { defaultAgent: 'dorkbot' } };
    const store = {
      get: (key: string) => stored[key],
      set: (key: string, value: unknown) => void (stored = { ...stored, [key]: value }),
    };
    seedDorkBotSwitch(store);
    const once = structuredClone(stored);
    expect(once).toEqual({ agents: { defaultAgent: 'dorkbot', dorkBot: 'on' } });
    seedDorkBotSwitch(store);
    expect(stored).toEqual(once);
  });
});
