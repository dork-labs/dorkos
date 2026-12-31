/**
 * The normal server hands the computer every turn-start hook (C19): the spin-off watch's
 * observer, a moved chat's starter reservation, the required room launches, the space rows a
 * chat's birth reads, and the listener that clears a chat's steering.
 * Each is registered by the space module that owns it when that module loads, so a boot that
 * stops loading one would leave its hook silent; this pins that it does not.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, vi } from 'vitest';
import { itColdStart } from './cold-start.js';
import './setup/reaches-a-turn.js';

const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-boot-hooks-')));

// A throwaway home: nothing here reads the real data folder or Claude folders.
beforeAll(() => {
  vi.stubEnv('HOME', sandbox);
  vi.stubEnv('DORK_HOME', path.join(sandbox, '.dork'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(sandbox, '.claude'));
});

afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(sandbox, { recursive: true, force: true });
});

describe('bootInProcessTestServer', () => {
  itColdStart('registers every turn-start hook', async () => {
    // The test setup file loads the required-launch store for every test file; start from a
    // fresh module graph so only what boot itself loads can register a hook.
    vi.resetModules();
    const { registeredTurnStartHooks } = await import('@dorkos/shared/turn-start-hooks');
    expect([...registeredTurnStartHooks()]).toEqual([]);
    const { bootInProcessTestServer } = await import('../harness-boot.js');
    const { turnStartersIdleListenerCount } =
      await import('../services/session/origin/active-turn-starter.js');
    const server = await bootInProcessTestServer(path.join(sandbox, '.dork'));
    try {
      expect([...registeredTurnStartHooks()].sort()).toEqual([
        'carried-starter',
        'chat-birth-sources',
        'required-launches',
        'spin-off-observer',
      ]);
      expect(turnStartersIdleListenerCount()).toBeGreaterThan(0);
      // Who started each chat's chain is kept: a note through the seam lands in the record.
      const { noteChatMinted } = await import('../services/core/turn-power/turn-start-marks.js');
      const { originRecordOf } =
        await import('../services/core/turn-power/chain-origin/origin-records.js');
      noteChatMinted('boot-chat');
      expect(originRecordOf('boot-chat')).toMatchObject({ history: 'born' });
    } finally {
      server.dispose();
    }
  });
});
