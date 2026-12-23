/**
 * The `'0.161.0'` key deletes `mcp.apiKey`, the shared MCP key from before
 * sign-in (DOR-5614), keeps the rest of the `mcp` section, and runs twice to
 * the same file, across the real `conf`/Ajv seam.
 *
 * `DORKOS_VERSION_OVERRIDE` is set before `lib/version.ts` loads, because a dev
 * tree's own version runs no `0.161.0` body. The assertions read the FILE, not
 * a manager read (DOR-1496).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.hoisted(() => {
  process.env.DORKOS_VERSION_OVERRIDE = '0.161.0';
});

import { ConfigManager } from '../config-manager.js';
import { dropLegacyMcpKey } from '../config-migrations/v0-147-onward.js';

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

/** A data directory holding a config from the release before this key. */
function seed(mcp: Record<string, unknown>): string {
  const home = mkdtempSync(join(tmpdir(), 'drop-legacy-mcp-key-config-'));
  homes.push(home);
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ version: 1, mcp, __internal__: { migrations: { version: '0.160.0' } } })
  );
  return home;
}

/** The `mcp` section as it sits on disk. */
function mcpOnDisk(home: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).mcp;
}

describe("the '0.161.0' shared MCP key removal", () => {
  it('deletes the key and keeps every other mcp setting', () => {
    const rateLimit = { enabled: false, maxPerWindow: 30, windowSecs: 120 };
    const home = seed({ enabled: false, apiKey: 'dork_mcp_made-up-old-key', rateLimit });
    new ConfigManager(home);
    const mcp = mcpOnDisk(home);
    expect(mcp).not.toHaveProperty('apiKey');
    expect(mcp).toMatchObject({ enabled: false, rateLimit });
    expect(readFileSync(join(home, 'config.json'), 'utf8')).not.toContain('dork_mcp_made-up');
  });

  it('is idempotent', () => {
    let stored: Record<string, unknown> = { mcp: { enabled: true, apiKey: null } };
    const store = {
      get: (key: string) => stored[key],
      set: (key: string, value: unknown) => void (stored = { ...stored, [key]: value }),
    };
    dropLegacyMcpKey(store);
    const once = structuredClone(stored);
    expect(once).toEqual({ mcp: { enabled: true } });
    dropLegacyMcpKey(store);
    expect(stored).toEqual(once);
  });
});
