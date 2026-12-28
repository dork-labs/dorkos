/**
 * The guarded config write, as the three doors reach it — and in particular as
 * `dorkos config set` reaches it (DOR-1247).
 *
 * ## Why this file and not a CLI test
 *
 * The CLI cannot execute this code from source. It reaches the server through a
 * specifier that only resolves once esbuild has rewritten it, so a test in
 * `packages/cli` can only assert that `handleConfigSet` calls the writer it was
 * handed — never what the writer DOES. That half is asserted there; this file is
 * the other half, running the real function against a real `ConfigManager` over
 * a real temp data directory, under the exact authority the CLI passes.
 *
 * Nothing here is mocked except the clock the logger writes to.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { ConfigManager } from '../../config-manager.js';
import type { ConfigWriteAuthority } from '../config-write.js';
import '../../../../__tests__/setup/reaches-a-turn.js';

/** The stop that turns the approval gate off for every session born after it. */
const AUTONOMY_STOP_PATH = 'runtimes.claudeCode.defaultTrustStop';

describe('applyGuardedConfigWrite', () => {
  let tmpDir: string;
  let configManager: ConfigManager;
  let applyGuardedConfigWrite: typeof import('../config-write.js').applyGuardedConfigWrite;
  let logConfigWrite: typeof import('../config-write.js').logConfigWrite;
  let LOCAL_OPERATOR_AUTHORITY: ConfigWriteAuthority;
  let OPERATOR_TOOL_AUTHORITY: ConfigWriteAuthority;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-config-write-'));
    process.env.DORK_HOME = tmpDir;

    const configModule = await import('../../config-manager.js');
    configManager = configModule.initConfigManager(tmpDir);

    const writeModule = await import('../config-write.js');
    applyGuardedConfigWrite = writeModule.applyGuardedConfigWrite;
    logConfigWrite = writeModule.logConfigWrite;
    LOCAL_OPERATOR_AUTHORITY = writeModule.LOCAL_OPERATOR_AUTHORITY;
    OPERATOR_TOOL_AUTHORITY = writeModule.OPERATOR_TOOL_AUTHORITY;
    // 30s, not the 10s default, as in feedback-draft.test.ts: the first test's
    // hook cold-imports the config modules and runs every config migration, and
    // on a loaded CI shard that has been measured past 10s (#5384, twice).
  }, 30_000);

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.resetModules();
  });

  /**
   * Every `info` line written while `run` executed.
   *
   * Spied on the real logger singleton, resolved through the same module
   * registry the code under test imported it from, so it is the very object the
   * write calls.
   */
  async function infoLines(run: () => void): Promise<string[]> {
    const { logger } = await import('../../../../lib/logger.js');
    const lines: string[] = [];
    const spy = vi.spyOn(logger, 'info').mockImplementation((...args: unknown[]) => {
      lines.push(String(args[0]));
    });
    try {
      run();
    } finally {
      spy.mockRestore();
    }
    return lines;
  }

  /** The stored value of a Claude-Code default trust stop. */
  function storedStop(): string | null {
    return configManager.get('runtimes').claudeCode.defaultTrustStop;
  }

  it('stores nothing for a name every object already has', () => {
    const before = configManager.getAll();
    const set = vi.spyOn(configManager, 'set');
    const result = applyGuardedConfigWrite({
      patch: { toString: 'x' },
      authority: LOCAL_OPERATOR_AUTHORITY,
      source: 'dorkos config set',
      writer: { kind: 'unattributed' },
    });
    expect(result.ok).toBe(true);
    expect(set).not.toHaveBeenCalled();
    expect(configManager.getAll()).toEqual(before);
  });

  describe('the permissions section (spec `agent-permissions` D10)', () => {
    it('keeps the refusal code `dorkos config set` compares as a literal', async () => {
      // If you are changing this, change `packages/cli/src/config-write.ts` too.
      const { USE_PERMISSIONS_API_CODE } = await import('../config-write.js');
      expect(USE_PERMISSIONS_API_CODE).toBe('USE_PERMISSIONS_API');
    });

    it('refuses any permissions key from every door, even the operator, and writes nothing', () => {
      // Only the permission routes write it, because only they carry a person's
      // yes AND an audit event. The operator authority is the strongest one this
      // function knows, so its refusal is the one that proves the rule.
      for (const authority of [LOCAL_OPERATOR_AUTHORITY, OPERATOR_TOOL_AUTHORITY]) {
        const result = applyGuardedConfigWrite({
          patch: { permissions: { preset: 'full' } },
          authority,
          source: 'dorkos config set',
          writer: { kind: 'unattributed' },
        });
        expect(result.ok).toBe(false);
        if (result.ok || result.kind !== 'refused') throw new Error('unreachable');
        expect(result.refusal).toMatchObject({
          status: 400,
          code: 'USE_PERMISSIONS_API',
          paths: ['permissions'],
        });
      }
      // Untouched: still the shipped default (ADR 261006-225605).
      expect(configManager.get('permissions').preset).toBe('trusted');
    });

    it('refuses the trusted sources, nested or dotted, from every door (spec `fewer-asks` §7.2)', () => {
      const entry = {
        kind: 'host',
        host: 'docs.example.com',
        id: 'ts_aaaaaaaa01',
        addedAt: '2026-12-21T12:00:00.000Z',
      };
      for (const patch of [
        { permissions: { trustedSources: [entry] } },
        { 'permissions.trustedSources': [entry] },
      ]) {
        for (const authority of [LOCAL_OPERATOR_AUTHORITY, OPERATOR_TOOL_AUTHORITY]) {
          const result = applyGuardedConfigWrite({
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
      expect(configManager.get('permissions').trustedSources).toEqual([]);
    });
  });

  describe('managed remote access (`cloud.remote`, DOR-2086)', () => {
    it('refuses the block from every door, nested or dotted, and writes nothing', () => {
      // Only `services/core/remote/remote-state.ts` writes it. A hand-written
      // `mode: 'managed'` here would be a selection with no consent behind it.
      const patches: Record<string, unknown>[] = [
        { cloud: { remote: { mode: 'managed' } } },
        { cloud: { remote: { credentialRef: 'file:remote-tunnel-x' } } },
        { 'cloud.remote.mode': 'managed' },
        { 'cloud.remote': { mode: 'managed' } },
      ];
      for (const authority of [LOCAL_OPERATOR_AUTHORITY, OPERATOR_TOOL_AUTHORITY]) {
        for (const patch of patches) {
          const result = applyGuardedConfigWrite({
            patch,
            authority,
            source: 'dorkos config set',
            writer: { kind: 'unattributed' },
          });
          if (result.ok || result.kind !== 'refused') throw new Error('expected a refusal');
          expect(result.refusal).toMatchObject({
            status: 400,
            code: 'USE_REMOTE_ACCESS_API',
            paths: ['cloud.remote'],
          });
        }
      }
      expect(configManager.get('cloud').remote.mode).toBe('off');
      expect(configManager.get('cloud').remote.credentialRef).toBeNull();
    });

    it('still lets the operator write a sibling `cloud` leaf', () => {
      const result = applyGuardedConfigWrite({
        patch: { cloud: { instanceName: 'desk' } },
        authority: LOCAL_OPERATOR_AUTHORITY,
        source: 'dorkos config set',
        writer: { kind: 'unattributed' },
      });
      expect(result.ok).toBe(true);
      expect(configManager.get('cloud').instanceName).toBe('desk');
      expect(configManager.get('cloud').remote.mode).toBe('off');
    });
  });

  describe('as `dorkos config set`, under the operator authority', () => {
    it('writes an operator-only setting and leaves a line naming the leaf and the door', async () => {
      // The write the CLI could always make, now with the record it never left.
      // `runtimes.claudeCode.defaultTrustStop` is the leaf DOR-1237 was about,
      // and it is `operator-only`: the point is that a person at their own
      // terminal may still move it, and that doing so is now visible.
      const lines = await infoLines(() => {
        const result = applyGuardedConfigWrite({
          patch: { runtimes: { claudeCode: { defaultTrustStop: 'act' } } },
          authority: LOCAL_OPERATOR_AUTHORITY,
          source: 'dorkos config set',
          writer: { kind: 'unattributed' },
        });
        expect(result.ok).toBe(true);
      });

      expect(storedStop()).toBe('act');
      expect(lines).toContain(`[Config] Patched by dorkos config set: ${AUTONOMY_STOP_PATH}`);
    });

    // The Full-autonomy acknowledgement is retired (ADR 261006-225605,
    // DOR-2739): a Full autonomy default is written like any other setting,
    // and the audit line is the record.
    it('writes a Full autonomy default straight through, and logs it', async () => {
      const lines = await infoLines(() => {
        const result = applyGuardedConfigWrite({
          patch: { runtimes: { claudeCode: { defaultTrustStop: 'autonomy' } } },
          authority: LOCAL_OPERATOR_AUTHORITY,
          source: 'dorkos config set',
          writer: { kind: 'unattributed' },
        });
        expect(result.ok).toBe(true);
      });

      expect(storedStop()).toBe('autonomy');
      expect(lines).toContain(`[Config] Patched by dorkos config set: ${AUTONOMY_STOP_PATH}`);
    });

    it('refuses a value the schema will not take, instead of storing it', async () => {
      const result = applyGuardedConfigWrite({
        patch: { server: { port: 'notanumber' } },
        authority: LOCAL_OPERATOR_AUTHORITY,
        source: 'dorkos config set',
        writer: { kind: 'unattributed' },
      });

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('unreachable');
      expect(result.kind).toBe('invalid');
      // The old `setDot` path wrote this string into the file, and the server
      // then silently ran on a default it never mentioned.
      expect(configManager.get('server').port).toBe(4242);
    });
  });

  describe('a default account written with ~ (runtimes.claudeCode.defaultAccount)', () => {
    /** Exactly the patch `dorkos config set runtimes.claudeCode.defaultAccount <value>` sends. */
    function configSet(value: string | null): void {
      const result = applyGuardedConfigWrite({
        patch: { runtimes: { claudeCode: { defaultAccount: value } } },
        authority: LOCAL_OPERATOR_AUTHORITY,
        source: 'dorkos config set',
        writer: { kind: 'unattributed' },
      });
      expect(result.ok).toBe(true);
    }

    function storedDefault(): unknown {
      return configManager.getDot('runtimes.claudeCode.defaultAccount');
    }

    it('stores ~/.claude2 from `dorkos config set` as the absolute folder', () => {
      configSet('~/.claude2');
      expect(storedDefault()).toBe(path.join(os.homedir(), '.claude2'));
    });

    it('stores an absolute folder unchanged, and null as null', () => {
      configSet('/Users/dev/.claude2');
      expect(storedDefault()).toBe('/Users/dev/.claude2');
      configSet(null);
      expect(storedDefault()).toBeNull();
    });

    it('expands a pre-0.65.0 activeAccount the heal carries across on the next runtimes write', () => {
      configManager.set('runtimes', {
        ...configManager.get('runtimes'),
        claudeCode: {
          ...configManager.get('runtimes').claudeCode,
          defaultAccount: null,
          activeAccount: '~/.claude2',
        } as never,
      });
      const result = applyGuardedConfigWrite({
        patch: { runtimes: { claudeCode: { persistentSession: true } } },
        authority: LOCAL_OPERATOR_AUTHORITY,
        source: 'dorkos config set',
        writer: { kind: 'unattributed' },
      });
      expect(result.ok).toBe(true);
      expect(storedDefault()).toBe(path.join(os.homedir(), '.claude2'));
    });
  });

  describe('as the config_patch tool, under the agent authority', () => {
    it('refuses the same operator-only leaf the CLI may write, and writes nothing', async () => {
      const { OPERATOR_ONLY_CONFIG_CODE } = await import('../config-write-policy.js');

      const result = applyGuardedConfigWrite({
        patch: { runtimes: { claudeCode: { defaultTrustStop: 'act' } } },
        authority: OPERATOR_TOOL_AUTHORITY,
        source: 'the config_patch tool',
        writer: { kind: 'agent', agentName: 'DorkBot' },
      });

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('unreachable');
      expect(result.kind).toBe('refused');
      if (result.kind !== 'refused') throw new Error('unreachable');
      expect(result.refusal.code).toBe(OPERATOR_ONLY_CONFIG_CODE);
      expect(result.refusal.paths).toEqual([AUTONOMY_STOP_PATH]);
      expect(storedStop()).toBeNull();
    });

    it('lets an ordinary preference through, and names the tool in the line', async () => {
      const lines = await infoLines(() => {
        const result = applyGuardedConfigWrite({
          patch: { ui: { theme: 'dark' } },
          authority: OPERATOR_TOOL_AUTHORITY,
          source: 'the config_patch tool',
          writer: { kind: 'agent', agentName: 'DorkBot' },
        });
        expect(result.ok).toBe(true);
      });

      expect(configManager.get('ui').theme).toBe('dark');
      expect(lines).toContain('[Config] Patched by the config_patch tool: ui.theme');
    });
  });

  describe('the display-name receipt (DOR-1022)', () => {
    /** What is stored right now, both leaves, off the real ConfigManager. */
    function storedName(): { displayName: string | null; source: unknown } {
      const profile = configManager.get('profile');
      return { displayName: profile.displayName, source: profile.displayNameSource };
    }

    /** One `config_patch` write, as DorkBot makes it. */
    function agentWrites(displayName: string | null, agentName: string | null = 'DorkBot') {
      return applyGuardedConfigWrite({
        patch: { profile: { displayName } },
        authority: OPERATOR_TOOL_AUTHORITY,
        source: 'the config_patch tool',
        writer: { kind: 'agent', agentName },
      });
    }

    /** One write through a general config door — `PATCH /api/config` or the CLI. */
    function configDoorWrites(displayName: string | null) {
      return applyGuardedConfigWrite({
        patch: { profile: { displayName } },
        authority: LOCAL_OPERATOR_AUTHORITY,
        source: 'PATCH /api/config',
        writer: { kind: 'unattributed' },
      });
    }

    it('stamps the agent that set a name, in the SAME write as the name', () => {
      // One write, both leaves: read back off the manager, a new name is never
      // seen carrying the previous writer's stamp.
      expect(agentWrites('Dalton').ok).toBe(true);
      expect(storedName()).toEqual({
        displayName: 'Dalton',
        source: { kind: 'agent', agentName: 'DorkBot' },
      });
    });

    it('records nobody for a name a general config door changed', () => {
      // Neither `PATCH /api/config` nor `dorkos config set` can say who is
      // behind it, so neither may claim the person. `null` is "no record": no
      // note is drawn and nobody is credited.
      expect(configDoorWrites('Dalton').ok).toBe(true);
      expect(storedName()).toEqual({ displayName: 'Dalton', source: null });
    });

    it('cannot launder an agent’s stamp back through the unattributed door', () => {
      // The attack, end to end against the real store: DorkBot sets the name and
      // raises the note, then the same agent `curl`s the identical value at
      // `PATCH /api/config` — which with login off admits any local caller —
      // hoping to be read as the person. The write moves nothing, so it says
      // nothing, and the agent's stamp is exactly where it was.
      expect(agentWrites('Dalton').ok).toBe(true);
      expect(configDoorWrites('Dalton').ok).toBe(true);
      expect(storedName()).toEqual({
        displayName: 'Dalton',
        source: { kind: 'agent', agentName: 'DorkBot' },
      });
    });

    it('does not re-stamp when an agent re-sends a name already stored', () => {
      expect(agentWrites('Dalton').ok).toBe(true);
      expect(agentWrites('Dalton', 'Impostor').ok).toBe(true);
      expect(storedName().source).toEqual({ kind: 'agent', agentName: 'DorkBot' });
    });

    it('records an agent it could not identify rather than nothing', () => {
      expect(agentWrites('Dalton', null).ok).toBe(true);
      expect(storedName().source).toEqual({ kind: 'agent', agentName: null });
    });

    it('clears the record when the name itself is cleared', () => {
      expect(agentWrites('Dalton').ok).toBe(true);
      expect(agentWrites(null).ok).toBe(true);
      expect(storedName()).toEqual({ displayName: null, source: null });
    });

    it('leaves the record alone for a patch that never names the display name', () => {
      expect(agentWrites('Dalton').ok).toBe(true);
      const result = applyGuardedConfigWrite({
        patch: { profile: { roles: ['Engineer'] } },
        authority: OPERATOR_TOOL_AUTHORITY,
        source: 'the config_patch tool',
        writer: { kind: 'agent', agentName: 'DorkBot' },
      });
      expect(result.ok).toBe(true);
      expect(configManager.get('profile').roles).toEqual(['Engineer']);
      expect(storedName().source).toEqual({ kind: 'agent', agentName: 'DorkBot' });
    });

    it('refuses an agent that tries to sign its own suggestion as the person’s', async () => {
      // The whole hint is worthless if the agent that raised it can clear it.
      // `profile.displayNameSource` is `operator-only`, so the patch is refused
      // WHOLE — the name it was smuggled in beside is not written either.
      const { OPERATOR_ONLY_CONFIG_CODE } = await import('../config-write-policy.js');
      expect(agentWrites('Dalton').ok).toBe(true);

      const result = applyGuardedConfigWrite({
        patch: { profile: { displayName: 'Dalton C', displayNameSource: { kind: 'operator' } } },
        authority: OPERATOR_TOOL_AUTHORITY,
        source: 'the config_patch tool',
        writer: { kind: 'agent', agentName: 'DorkBot' },
      });

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('unreachable');
      expect(result.kind).toBe('refused');
      if (result.kind !== 'refused') throw new Error('unreachable');
      expect(result.refusal.code).toBe(OPERATOR_ONLY_CONFIG_CODE);
      expect(result.refusal.paths).toContain('profile.displayNameSource.kind');
      expect(storedName()).toEqual({
        displayName: 'Dalton',
        source: { kind: 'agent', agentName: 'DorkBot' },
      });
    });
  });

  describe('recording a Files & commands move (spec `agent-permissions` D10)', () => {
    it('tells the listener exactly which stops moved, after the write lands', async () => {
      const { onTrustStopChange } = await import('../config-write.js');
      const heard: unknown[] = [];
      onTrustStopChange((moves, write) => heard.push({ moves, source: write.source }));
      try {
        const result = applyGuardedConfigWrite({
          patch: { runtimes: { defaultTrustStop: 'ask', codex: { defaultTrustStop: 'act' } } },
          authority: LOCAL_OPERATOR_AUTHORITY,
          source: 'dorkos config set',
          writer: { kind: 'unattributed' },
        });
        expect(result.ok).toBe(true);
        expect(heard).toEqual([
          {
            moves: [
              // The global stop ships at Full autonomy (ADR 261006-225605).
              { before: 'autonomy', after: 'ask' },
              { runtime: 'codex', before: null, after: 'act' },
            ],
            source: 'dorkos config set',
          },
        ]);
      } finally {
        onTrustStopChange(undefined);
      }
    });

    it('stays quiet for a write that moves no stop, and for a refused one', async () => {
      const { onTrustStopChange } = await import('../config-write.js');
      const heard: unknown[] = [];
      onTrustStopChange((moves) => heard.push(moves));
      try {
        applyGuardedConfigWrite({
          patch: { ui: { theme: 'dark' } },
          authority: LOCAL_OPERATOR_AUTHORITY,
          source: 'dorkos config set',
          writer: { kind: 'unattributed' },
        });
        // An agent may not move a stop, so the refused write moved nothing.
        applyGuardedConfigWrite({
          patch: { runtimes: { claudeCode: { defaultTrustStop: 'autonomy' } } },
          authority: OPERATOR_TOOL_AUTHORITY,
          source: 'the config_patch tool',
          writer: { kind: 'agent', agentName: 'DorkBot' },
        });
        expect(heard).toEqual([]);
      } finally {
        onTrustStopChange(undefined);
      }
    });
  });

  describe('logConfigWrite, for the writers that have their own gate', () => {
    it('names the fully-qualified path and never the value', async () => {
      // `tunnel.authtoken` is a secret the schema declares as one. A writer
      // that sets it logs through here, which is only safe because the line
      // carries paths and nothing else.
      const before = configManager.get('tunnel');
      configManager.set('tunnel', { ...before, authtoken: 'ngrok-do-not-log-me' });

      const lines = await infoLines(() => {
        logConfigWrite('the tunnel setup', 'tunnel', before, configManager.get('tunnel'));
      });

      expect(lines).toContain('[Config] Set by the tunnel setup: tunnel.authtoken');
      expect(lines.join('\n')).not.toContain('ngrok-do-not-log-me');
    });

    it('says nothing when the writer changed nothing', async () => {
      const unchanged = configManager.get('tunnel');

      const lines = await infoLines(() => {
        logConfigWrite('the tunnel route', 'tunnel', unchanged, configManager.get('tunnel'));
      });

      expect(lines.filter((line) => line.startsWith('[Config] Set by'))).toEqual([]);
    });
  });
});
