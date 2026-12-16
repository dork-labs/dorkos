/**
 * The `'0.146.0'` key writes `telemetry.channelNotice: null` where the stored
 * `telemetry` section lacks it (DOR-4999, ADR 261122-133041), and an explicit
 * prior answer survives it untouched, across the real `conf`/Ajv seam.
 *
 * `DORKOS_VERSION_OVERRIDE` is set before `lib/version.ts` loads, because a dev
 * tree's own version runs no `0.146.0` body. The assertions read the FILE, not
 * a manager read (DOR-1496).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.hoisted(() => {
  process.env.DORKOS_VERSION_OVERRIDE = '0.146.0';
});

import { ConfigManager } from '../config-manager.js';

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

/** A data directory holding a config from the release before this key. */
function seed(telemetry: Record<string, unknown>): string {
  const home = mkdtempSync(join(tmpdir(), 'channel-notice-config-'));
  homes.push(home);
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ version: 1, telemetry, __internal__: { migrations: { version: '0.145.0' } } })
  );
  return home;
}

/** The `telemetry` section as it sits on disk. */
function telemetryOnDisk(home: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).telemetry;
}

describe("the '0.146.0' channel notice migration", () => {
  it('records "never shown" and keeps an explicit answer exactly as it was', () => {
    const answered = {
      userHasDecided: true,
      install: false,
      heartbeat: true,
      usage: false,
      linkAnalyticsToAccount: false,
      lastPromptedVersion: '0.120.0',
    };
    const home = seed(answered);
    new ConfigManager(home);
    expect(telemetryOnDisk(home)).toMatchObject({ ...answered, channelNotice: null });
  });

  it('keeps a record the server already wrote', () => {
    const notice = { version: '0.146.0', informed: false, cardShown: true };
    const home = seed({ userHasDecided: false, channelNotice: notice });
    new ConfigManager(home);
    expect(telemetryOnDisk(home).channelNotice).toEqual(notice);
  });
});
