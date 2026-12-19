/**
 * @vitest-environment node
 *
 * The usage channel's live doe answer (DOR-5695), through the real readiness
 * reads over a throwaway config. The bug this guards: `runtimes.doe.enabled`
 * is on by default, and the install group once named doe from that switch
 * alone, on every install.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { initConfigManager } from '../../../../services/core/config-manager.js';
import { doeOnNow, liveInstallGroupFacts } from '../usage-install-facts.js';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'usage-install-facts-'));
  initConfigManager(path.join(root, 'config'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('doeOnNow', () => {
  it('is no for a fresh install: switched on, but nothing it can run on yet', () => {
    expect(doeOnNow()).toBe(false);
  });

  it('is no when the settings cannot be read', () => {
    expect(
      doeOnNow(() => {
        throw new Error('unreadable');
      })
    ).toBe(false);
  });
});

describe('liveInstallGroupFacts', () => {
  it('does not name doe for a fresh install', () => {
    expect(liveInstallGroupFacts().runtimeKinds).not.toContain('doe');
  });
});
