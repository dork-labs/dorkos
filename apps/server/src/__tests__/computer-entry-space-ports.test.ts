/**
 * What the computer entry takes from its home beside the tools and the facts (C23b part 4): the
 * space side's half of a turn, every turn-start hook, and who says where git may run. A gap stops
 * the start.
 */
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { ClaudeCodeRuntime } from '../services/runtimes/claude-code/claude-code-runtime.js';
import { itColdStart } from './cold-start.js';
import './setup/reaches-a-turn.js';

let root: string;
let home: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'computer-ports-')));
  home = path.join(root, 'agents', 'tide-reader');
  mkdirSync(home, { recursive: true });
  vi.stubEnv('HOME', path.join(root, 'home'));
  vi.stubEnv('DORK_HOME', path.join(root, 'dork'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(root, 'home', '.claude'));
  vi.stubEnv('DORKOS_BOUNDARY', root);
  // Only what the entry itself fills in counts, never the test setup's wiring.
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  rmSync(root, { recursive: true, force: true });
});

/** The entry and a home for it, from one fresh module graph. */
async function load() {
  const { startComputer } = await import('../computer-entry.js');
  const { createSpaceDouble } = await import('../startup/compose/__tests__/space-double.js');
  const double = createSpaceDouble({ id: 'agent-1', name: 'tide-reader', home });
  const start = (ports = double.ports, runtimes: AgentRuntime[] = []) =>
    startComputer({
      home: 'in-process',
      ports,
      dorkHome: path.join(root, 'dork'),
      port: 0,
      runtimes,
      onRefused: 'throw',
    });
  return { double, start };
}

describe('the computer entry', () => {
  itColdStart('hands in every turn-start hook, and a chat takes its new id', async () => {
    const { registeredTurnStartHooks } = await import('@dorkos/shared/turn-start-hooks');
    expect([...registeredTurnStartHooks()]).toEqual([]);
    const { start } = await load();
    const entry = await start();
    try {
      expect([...registeredTurnStartHooks()].sort()).toEqual([
        'carried-starter',
        'chat-birth-sources',
        'required-launches',
        'spin-off-observer',
      ]);
      const { runtimeRegistry } = await import('../services/core/runtime-registry.js');
      await runtimeRegistry.persistSessionRuntime('chat-old', 'computer-proof', {
        kind: 'session-relay',
        newChat: true,
      } as never);
      await runtimeRegistry.rekeySessionSettings('chat-old', 'chat-new');
      expect(await runtimeRegistry.getSessionRuntimeType('chat-new')).toBe('computer-proof');
    } finally {
      await entry.stop();
    }
  });

  itColdStart('does not start with an answer missing from its home’s half of a turn', async () => {
    const { double, start } = await load();
    const { noteTurnWords: _gone, ...most } = double.ports.spaceTurns;
    await expect(start({ ...double.ports, spaceTurns: most as never })).rejects.toThrow(
      /cannot start.*\(noteTurnWords\)/u
    );
    await expect(start({ ...double.ports, spaceTurns: undefined as never })).rejects.toThrow(
      /cannot start.*lastTurnLevel/u
    );
    const { record: _unfilled, ...calls } = double.ports.spaceTurns.toolCalls;
    const partly = { ...double.ports.spaceTurns, toolCalls: calls as never };
    await expect(start({ ...double.ports, spaceTurns: partly })).rejects.toThrow(
      /cannot start.*\(toolCalls\.record\)/u
    );
    await (await start()).stop();
  });

  itColdStart('runs no real runtime until every writer of its home’s is handed in', async () => {
    const { double, start } = await load();
    const { FakeAgentRuntime } = await import('@dorkos/test-utils');
    const { runtimeRegistry } = await import('../services/core/runtime-registry.js');
    const saved = async () => true;
    const nothing = () => undefined;
    // Each slot by its setter's name: its module, and what fills it.
    const slots: [string, () => Promise<object>, unknown][] = [
      [
        'setOwnFolderWriter',
        () => import('../services/runtimes/claude-code/folder-settings/own-folder-watch.js'),
        saved,
      ],
      [
        'setFullLoadWriter',
        () => import('../services/runtimes/claude-code/folder-settings/full-load-line.js'),
        saved,
      ],
      [
        'setRunlessRefusalWriter',
        () => import('../services/runtimes/shared/policy/mark-refusal-report.js'),
        nothing,
      ],
      [
        'setRunlessRenameWriter',
        () => import('../services/core/record-producer/record-producer.js'),
        nothing,
      ],
      [
        'setLiveRunRead',
        () => import('../services/core/record-producer/record-producer.js'),
        nothing,
      ],
      [
        'setLaunchChangeReporter',
        () => import('../services/session/launch/launch-audit.js'),
        saved,
      ],
      ['setLaunchAuditWriter', () => import('../services/session/launch/launch-audit.js'), nothing],
      [
        'setProjectConfigActivity',
        () => import('../services/runtimes/codex/app-server/project-config-activity.js'),
        nothing,
      ],
      [
        'setCodexAccountFolderActivity',
        () => import('../services/runtimes/codex/transport/account-folder-notice.js'),
        nothing,
      ],
      [
        'setPluginRestartActivity',
        () => import('../services/runtimes/opencode/messaging/project-plugin-recheck.js'),
        nothing,
      ],
      [
        'setTurnHeldSink',
        () => import('../services/session/turn-port/pause/turn-held.js'),
        nothing,
      ],
      [
        'setAccountLoginNoticeSink',
        () => import('../services/runtimes/claude-code/accounts/account-login-metadata.js'),
        nothing,
      ],
      [
        'setTurnContextStore',
        () => import('../services/session/turn-context/record-turn-context.js'),
        {},
      ],
    ];
    const writers: Record<string, (filled: boolean) => void> = {};
    for (const [name, open, filler] of slots) {
      const set = ((await open()) as Record<string, (next: unknown) => void>)[name]!;
      const nulls = ['setTurnContextStore', 'setAccountLoginNoticeSink'];
      const empty = nulls.includes(name) ? null : undefined;
      writers[name] = (filled) => set(filled ? filler : empty);
    }
    // Claude Code holds one itself; a rename of either name there fails the typecheck here.
    const reloads: Pick<ClaudeCodeRuntime, 'pluginReloadActivity' | 'setPluginReloadActivity'> = {
      pluginReloadActivity: undefined,
      setPluginReloadActivity(port) {
        this.pluginReloadActivity = port;
      },
    };
    const claude = Object.assign(new FakeAgentRuntime('claude-code'), reloads);
    writers.setPluginReloadActivity = (filled) =>
      claude.setPluginReloadActivity(filled ? nothing : undefined);
    const names = Object.keys(writers);
    const real = () => start(double.ports, [claude]);
    const refusal = () =>
      real().then(
        () => 'it started',
        (error: Error) => error.message
      );
    /** The writers a refusal names. */
    const named = (message: string) => names.filter((name) => message.includes(name));

    expect(named(await refusal())).toEqual(names);
    for (const fill of Object.values(writers)) fill(true);
    for (const name of names) {
      writers[name]!(false);
      const message = await refusal();
      expect(message).toContain('cannot run claude-code');
      expect(named(message)).toEqual([name]);
      writers[name]!(true);
    }
    // An answer still the port's own closed one, or no word of the pauses, stops it too.
    const { UNWIRED_SPACE_TURNS } = await import('@dorkos/shared/space-turn-port');
    const { ports } = double;
    const { lastTurnLevel, toolCalls } = UNWIRED_SPACE_TURNS;
    const calls = { ...ports.spaceTurns.toolCalls, record: toolCalls.record };
    const closed = { ...ports.spaceTurns, lastTurnLevel, toolCalls: calls };
    await expect(start({ ...ports, spaceTurns: closed }, [claude])).rejects.toThrow(
      /its home answers nothing for lastTurnLevel, toolCalls\.record\.$/u
    );
    await expect(start({ ...ports, pauses: () => undefined }, [claude])).rejects.toThrow(
      /: nothing tells it which agents are paused\.$/u
    );
    expect(runtimeRegistry.listRuntimes()).toEqual([]);
    await (await real()).stop();
    expect(runtimeRegistry.listRuntimes()).toHaveLength(1);
  });

  itColdStart(
    'refuses a post naming a protected file itself, though its home would let it by',
    async () => {
      const { double, start } = await load();
      const asked: string[] = [];
      const preGateRefusal = (id: string) => {
        asked.push(id);
        return null;
      };
      const entry = await start({
        ...double.ports,
        spaceTurns: { ...double.ports.spaceTurns, preGateRefusal },
      });
      try {
        const { createProtectedFileHook } =
          await import('../services/runtimes/claude-code/tool-gate/protected-file-hook.js');
        const secret = path.join(root, 'dork', 'host.key');
        writeFileSync(secret, 'made-up-key');
        linkSync(secret, path.join(home, 'linked.txt'));
        writeFileSync(path.join(home, 'notes.md'), 'notes');
        const turn = { cwd: home, agentPath: home, sessionId: () => 'chat-1' };
        const hook = createProtectedFileHook(turn);
        const post = (file: string) =>
          hook(
            {
              hook_event_name: 'PreToolUse',
              tool_name: 'mcp__dorkos__post_to_room',
              tool_input: { roomId: 'room-1', text: 'here', attachments: [file] },
            } as never,
            'call-1',
            { signal: new AbortController().signal }
          );
        for (const file of [secret, 'linked.txt']) {
          expect(await post(file)).toMatchObject({
            hookSpecificOutput: { permissionDecision: 'deny' },
          });
        }
        // Refused on this computer: its home was not even asked, and nothing was sent there.
        expect(asked).toEqual([]);
        expect(double.records).toEqual([]);
        expect(double.toolServers).toEqual([]);
        // A plain file goes on, so the refusals above are about the files.
        expect(await post('notes.md')).toEqual({});
        expect(asked).toEqual(['rooms.post']);
      } finally {
        await entry.stop();
      }
    }
  );

  itColdStart('takes the home’s half of a turn away when it stops', async () => {
    const { start } = await load();
    const entry = await start();
    const { requireSpaceTurns } = await import('@dorkos/shared/space-turn-port');
    expect(() => requireSpaceTurns()).not.toThrow();
    await entry.stop();
    expect(() => requireSpaceTurns()).toThrow(/cannot start/u);
  });

  itColdStart(
    'runs git where its home says it may, and in no agents folder of its own',
    async () => {
      const { double, start } = await load();
      const elsewhere = path.join(root, 'elsewhere');
      mkdirSync(elsewhere);
      const entry = await start();
      try {
        const { configManager } = await import('../services/core/config-manager.js');
        configManager.set('agents', {
          ...configManager.get('agents'),
          defaultDirectory: elsewhere,
        });
        const { mayRunGitIn } = await import('../services/core/git-status.js');
        // Its home names no folder it may run in: outside the data folder is no exception.
        expect(mayRunGitIn(elsewhere)).toBe(false);
        expect(mayRunGitIn(root)).toBe(false);
      } finally {
        await entry.stop();
      }
      const asked: string[] = [];
      const agentFacts = {
        ...double.ports.agentFacts,
        mayRunGit: (dir: string) => (asked.push(dir), dir === root),
      };
      const again = await start({ ...double.ports, agentFacts });
      try {
        const { mayRunGitIn } = await import('../services/core/git-status.js');
        expect(mayRunGitIn(root)).toBe(true);
        expect(mayRunGitIn(elsewhere)).toBe(false);
        expect(asked).toEqual([root, elsewhere]);
      } finally {
        await again.stop();
      }
    }
  );

  itColdStart('picks no account: nothing on it can name a project', async () => {
    const { start } = await load();
    const entry = await start();
    try {
      const { rankAccounts } = await import('../services/core/usage/account-ranking.js');
      await expect(rankAccounts({ cwd: root } as never)).rejects.toThrow(/chose no account/u);
    } finally {
      await entry.stop();
    }
  });
});
