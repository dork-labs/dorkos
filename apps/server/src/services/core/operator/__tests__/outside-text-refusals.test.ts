/**
 * No door but the person-only permission routes changes the Outside text switch (spec
 * `fewer-asks` §7.1, §10 item 5): the general config write refuses it nested or dotted, under
 * every authority, and the agent manifest write refuses an agent's own stop by its section.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { ConfigManager } from '../../config-manager.js';
import { findOperatorOnlyAgentPaths } from '../agent-write-policy.js';
import '../../../../__tests__/setup/reaches-a-turn.js';

describe('the general config write', () => {
  let tmpDir: string;
  let configManager: ConfigManager;
  let write: typeof import('../config-write.js');

  // 30s: the first hook cold-imports the config modules and runs every config migration.
  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-outside-text-'));
    process.env.DORK_HOME = tmpDir;
    configManager = (await import('../../config-manager.js')).initConfigManager(tmpDir);
    write = await import('../config-write.js');
  }, 30_000);

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.resetModules();
  });

  it('starts at Ask, and turns a stranger starts at Ask', () => {
    expect(configManager.get('permissions')).toMatchObject({
      outsideText: 'ask',
      strangerTurns: 'ask',
    });
  });

  it('refuses the switch nested or dotted, from every door', () => {
    for (const patch of [
      { permissions: { outsideText: 'off' } },
      { 'permissions.outsideText': 'off' },
      { 'permissions.strangerTurns': 'off' },
    ]) {
      for (const authority of [write.LOCAL_OPERATOR_AUTHORITY, write.OPERATOR_TOOL_AUTHORITY]) {
        const result = write.applyGuardedConfigWrite({
          patch,
          authority,
          source: 'the config_patch tool',
          writer: { kind: 'unattributed' },
        });
        expect(result.ok).toBe(false);
        if (result.ok || result.kind !== 'refused') throw new Error('unreachable');
        expect(result.refusal).toMatchObject({ code: 'USE_PERMISSIONS_API' });
      }
    }
    expect(configManager.get('permissions').outsideText).toBe('ask');
  });
});

describe('the agent manifest write', () => {
  it('refuses an agent’s own Outside text stop by its section', () => {
    expect(findOperatorOnlyAgentPaths({ permissions: { outsideText: 'off' } })).toEqual([
      'permissions',
    ]);
  });
});
