/**
 * How many agent chats run at once (`runtimes.maxAgentChats`) is the person's
 * to change (DOR-3413, DOR-3441). An agent that could raise it would be lifting
 * its own limit, so the `config_patch` tool's agent authority is refused and
 * writes nothing, while the same patch under the person's authority lands and
 * the held-back launch's sentence names the new number and where a person
 * changes it.
 *
 * Runs the real guarded writer against a real `ConfigManager` over a temp data
 * directory, as `config-write-load-gate.test.ts` does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { ConfigManager } from '../../config-manager.js';
import type { ConfigWriteAuthority } from '../config-write.js';

describe('agent chats at once is the person’s to change', () => {
  let tmpDir: string;
  let configManager: ConfigManager;
  let applyGuardedConfigWrite: typeof import('../config-write.js').applyGuardedConfigWrite;
  let LOCAL_OPERATOR_AUTHORITY: ConfigWriteAuthority;
  let OPERATOR_TOOL_AUTHORITY: ConfigWriteAuthority;
  let OPERATOR_ONLY_CONFIG_CODE: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-config-write-agent-chats-'));
    process.env.DORK_HOME = tmpDir;
    configManager = (await import('../../config-manager.js')).initConfigManager(tmpDir);
    const writeModule = await import('../config-write.js');
    applyGuardedConfigWrite = writeModule.applyGuardedConfigWrite;
    LOCAL_OPERATOR_AUTHORITY = writeModule.LOCAL_OPERATOR_AUTHORITY;
    OPERATOR_TOOL_AUTHORITY = writeModule.OPERATOR_TOOL_AUTHORITY;
    OPERATOR_ONLY_CONFIG_CODE = (await import('../config-write-policy.js'))
      .OPERATOR_ONLY_CONFIG_CODE;
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.resetModules();
  });

  it('refuses an agent’s config_patch of runtimes.maxAgentChats and writes nothing', () => {
    const result = applyGuardedConfigWrite({
      patch: { runtimes: { maxAgentChats: 64 } },
      authority: OPERATOR_TOOL_AUTHORITY,
      source: 'the config_patch tool',
      writer: { kind: 'agent', agentName: 'Scout' },
    });

    expect(result.ok).toBe(false);
    if (result.ok || result.kind !== 'refused') throw new Error('unreachable');
    expect(result.refusal.code).toBe(OPERATOR_ONLY_CONFIG_CODE);
    expect(result.refusal.paths).toEqual(['runtimes.maxAgentChats']);
    expect(configManager.get('runtimes').maxAgentChats).toBe(8);
  });

  it('lets the person raise it, and the wait names the new number and where to change it', async () => {
    const result = applyGuardedConfigWrite({
      patch: { runtimes: { maxAgentChats: 12 } },
      authority: LOCAL_OPERATOR_AUTHORITY,
      source: 'the Control Center',
      writer: { kind: 'unattributed' },
    });
    expect(result.ok).toBe(true);
    expect(configManager.get('runtimes').maxAgentChats).toBe(12);

    const { agentLaunchCapMessage } = await import('../../../session/launch/launch-cap.js');
    const { MACHINE_FULL_NOTE } =
      await import('../../../conversations/chat-messages/sending/chat-turn-hand-over.js');
    // Words a person can act on, plus the key for `dorkos config set`.
    expect(agentLaunchCapMessage()).toMatch(
      /\(12\).*Control Center, under "Agent chats at once" \(runtimes\.maxAgentChats\)/
    );
    expect(MACHINE_FULL_NOTE).toMatch(
      /Control Center, under "Agent chats at once" \(runtimes\.maxAgentChats\)/
    );
  });
});
