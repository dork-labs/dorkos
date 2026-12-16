/**
 * `publishing.limits` (DOR-5405): the `'0.148.0'` key settles a hand-written
 * section across the real `conf`/Ajv seam, and no value can ever go above
 * the most DorkOS Publish's contract states, neither through the schema nor
 * through a read.
 *
 * `DORKOS_VERSION_OVERRIDE` is set before `lib/version.ts` loads, because a dev
 * tree's own version runs no `0.148.0` body. The assertions read the FILE, not
 * a manager read (DOR-1496).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PUBLISHING_LIMIT_MAX,
  PublishingConfigSchema,
  clampPublishingLimits,
} from '@dorkos/shared/config-schema';
import { TEST_PUBLISH_LIMITS } from '../../../../../../packages/cloud-api/src/__tests__/support/publish-test-store.js';

vi.hoisted(() => {
  process.env.DORKOS_VERSION_OVERRIDE = '0.148.0';
});

import { ConfigManager, settlePublishingLimits } from '../config-manager.js';

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

/** A data directory holding a config from the release before this key. */
function seed(publishing: unknown): string {
  const home = mkdtempSync(join(tmpdir(), 'publishing-limits-config-'));
  homes.push(home);
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ version: 1, publishing, __internal__: { migrations: { version: '0.147.0' } } })
  );
  return home;
}

/** The `publishing` section as it sits on disk. */
function publishingOnDisk(home: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).publishing;
}

describe("the '0.148.0' publishing limits migration", () => {
  it('writes the limits into a hand-written section that lacks them', () => {
    const home = seed({});
    new ConfigManager(home);
    expect(publishingOnDisk(home)).toEqual({ limits: { ...PUBLISHING_LIMIT_MAX } });
  });

  it('keeps a limit a person lowered and fills the other', () => {
    const home = seed({ limits: { versionBytes: 5000 } });
    new ConfigManager(home);
    expect(publishingOnDisk(home)).toEqual({
      limits: { versionBytes: 5000, versionFiles: PUBLISHING_LIMIT_MAX.versionFiles },
    });
  });

  it('holds a stored value to the maximum, and runs twice to the same result', () => {
    let stored: Record<string, unknown> = {
      publishing: { limits: { versionBytes: 9_000_000_000, versionFiles: 'lots' } },
    };
    const store = {
      get: (key: string) => stored[key],
      set: (key: string, value: unknown) => void (stored = { ...stored, [key]: value }),
    };
    settlePublishingLimits(store);
    const once = structuredClone(stored);
    expect(once.publishing).toEqual({ limits: { ...PUBLISHING_LIMIT_MAX } });
    settlePublishingLimits(store);
    expect(stored).toEqual(once);
  });
});

describe('the publishing limits can never go above the service maximum', () => {
  it('the schema refuses a value one past the maximum', () => {
    const over = { versionBytes: PUBLISHING_LIMIT_MAX.versionBytes + 1, versionFiles: 1 };
    expect(PublishingConfigSchema.safeParse({ limits: over }).success).toBe(false);
    const filesOver = { versionBytes: 1, versionFiles: PUBLISHING_LIMIT_MAX.versionFiles + 1 };
    expect(PublishingConfigSchema.safeParse({ limits: filesOver }).success).toBe(false);
  });

  it('a read clamps an over-large value and keeps a lower one', () => {
    expect(clampPublishingLimits({ versionBytes: 1e12, versionFiles: 7 })).toEqual({
      versionBytes: PUBLISHING_LIMIT_MAX.versionBytes,
      versionFiles: 7,
    });
  });

  it.each([0, -5, 0.5])('a read takes a hand-written %s as 1, never as the maximum', (value) => {
    expect(clampPublishingLimits({ versionBytes: value, versionFiles: value })).toEqual({
      versionBytes: 1,
      versionFiles: 1,
    });
  });

  it('a read rounds a whole-number-and-a-bit down', () => {
    expect(clampPublishingLimits({ versionBytes: 2500.9, versionFiles: 7.5 })).toEqual({
      versionBytes: 2500,
      versionFiles: 7,
    });
  });

  it("the maximum is the contract's test service's version limits", () => {
    expect(PUBLISHING_LIMIT_MAX).toEqual({
      versionBytes: TEST_PUBLISH_LIMITS.versionBytes,
      versionFiles: TEST_PUBLISH_LIMITS.versionFiles,
    });
  });
});
