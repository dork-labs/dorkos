/**
 * A turn a runtime starts on its own (`onRuntimeTurn`: a wake after background work, a helper's
 * report) passes the same audit and outside-text watch as a turn sent to it (DOR-5747): a call in
 * it that reads outside text marks the chat, and each of its tool calls is recorded. Run through
 * the whole registration seam, for every runtime type, since the seam is where the watch is placed.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { decorateRuntime } from '../decorate-runtime.js';
import { marksOf } from '../../turn-power/turn-levels.js';
import { agentMarksRunning } from '../../turn-power/turn-marks.js';
import { resetLiveOutsiderTurns } from '../../turn-power/live-outsider-turns.js';
import { setAgentHomeRegistry } from '../../agent-identity/agent-home.js';
import { setTrustedSourcesPort } from '../../turn-power/mark-record/trusted-sources.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import {
  SCOUT,
  setUpScopedAuditTrail,
  toolRows,
} from '../../../record/audit/__tests__/tool-use-harness.js';
import { withTestRunIds } from '../../../../__tests__/setup/turn-rules-wiring.js';
import '../../agent-identity/__tests__/wire-test-facts.js';

/**
 * A git linked worktree on disk, of a repo that is no agent's home, whose registry fails when it is
 * asked for the rooms folder (the one owner lookup not caught inside it): the first time only, or
 * every time.
 *
 * @param fails - `'once'` or `'always'`.
 */
function worktreeWhoseLookupFails(fails: 'once' | 'always'): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'own-turn-')));
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  const gitDir = path.join(root, 'repo', '.git', 'worktrees', 'wt');
  const worktree = path.join(root, 'wt');
  fs.mkdirSync(gitDir, { recursive: true });
  fs.mkdirSync(worktree);
  fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${gitDir}\n`);
  fs.writeFileSync(path.join(gitDir, 'gitdir'), `${path.join(worktree, '.git')}\n`);
  fs.writeFileSync(path.join(gitDir, 'commondir'), '../..\n');
  let failed = false;
  setAgentHomeRegistry({
    isRegisteredHome: (dir) => dir === SCOUT.home,
    listRegisteredHomes: () => [SCOUT.home],
    managedWorkspaceOwner: () => null,
    get roomsDir(): string | null {
      if (failed && fails === 'once') return null;
      failed = true;
      throw new Error('registry unavailable');
    },
  });
  return worktree;
}

/** A runtime of `type` that can start a turn of its own, and reports a session's folder as told. */
function fake(type: string, sessionCwd: () => string | undefined = () => undefined) {
  let wake: ((sessionId: string, events: AsyncIterable<StreamEvent>) => void) | undefined;
  let unsubscribed = false;
  const runtime = {
    type,
    getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
    getSessionCwd: sessionCwd,
    async *sendMessage(): AsyncGenerator<StreamEvent> {
      yield { type: 'done', data: {} } as StreamEvent;
    },
    onRuntimeTurn: (listener: typeof wake) => {
      wake = listener;
      return () => {
        unsubscribed = true;
      };
    },
  } as unknown as AgentRuntime;
  return {
    runtime,
    startOwnTurn: (id: string, events: AsyncIterable<StreamEvent>) => wake!(id, events),
    unsubscribed: () => unsubscribed,
  };
}

/** Drain the turn a decorated runtime starts on its own. */
async function drainOwnTurn(
  registered: AgentRuntime,
  start: () => void
): Promise<{ seen: string[]; unsubscribe: () => void }> {
  let own: AsyncIterable<StreamEvent> | undefined;
  const unsubscribe = registered.onRuntimeTurn!((_id, events) => {
    own = events;
  });
  start();
  const seen: string[] = [];
  for await (const event of own!) seen.push(event.type);
  return { seen, unsubscribe };
}

/** One call to `tool` that finishes, as each runtime streams it. */
async function* readsOutside(tool: string): AsyncGenerator<StreamEvent> {
  const data = { toolCallId: 'call-1', toolName: tool, input: '{"url":"https://example.com/a"}' };
  yield { type: 'tool_call_start', data } as StreamEvent;
  yield { type: 'tool_result', data: { ...data, status: 'complete' } } as StreamEvent;
  yield { type: 'done', data: {} } as StreamEvent;
}

/** Each runtime type, and a tool its name alone says reads outside text. */
const RUNTIMES: [type: string, tool: string][] = [
  ['claude-code', 'WebFetch'],
  ['codex', 'WebSearch'],
  ['opencode', 'webfetch'],
  ['doe', 'web_fetch'],
];

describe('a turn a runtime starts on its own', () => {
  it.each(RUNTIMES)(
    '%s: a read of outside text in it marks the chat and its call is recorded',
    async (type, tool) => {
      const db = setUpScopedAuditTrail();
      const sessionId = `wake-${type}`;
      const { runtime, startOwnTurn } = fake(type);
      const registered = withTestRunIds(
        decorateRuntime(runtime, { storedPermissionModeOf: () => undefined })
      );
      // The chat's last sent turn stood in the agent's home and read nothing from outside.
      for await (const _event of registered.sendMessage(sessionId, 'hi', { cwd: SCOUT.home })) {
        // drain
      }
      expect(marksOf(sessionId, undefined).outsider).not.toBe(true);

      const { seen } = await drainOwnTurn(registered, () =>
        startOwnTurn(sessionId, readsOutside(tool))
      );

      expect(seen).toEqual(['tool_call_start', 'tool_result', 'done']);
      expect(marksOf(sessionId, undefined).outsider).toBe(true);
      expect(toolRows(db)).toEqual([
        expect.objectContaining({
          outcome: 'ok',
          actorKind: 'agent',
          actorId: SCOUT.id,
          source: expect.objectContaining({ runtime: type, sessionId, toolCallId: 'call-1' }),
        }),
      ]);
    }
  );

  it('reads the agent from the folder the runtime reports when no sent turn named one', async () => {
    const db = setUpScopedAuditTrail();
    const sessionId = 'wake-after-restart';
    const { runtime, startOwnTurn, unsubscribed } = fake('codex', () => SCOUT.home);
    const registered = withTestRunIds(
      decorateRuntime(runtime, { storedPermissionModeOf: () => undefined })
    );

    const { unsubscribe } = await drainOwnTurn(registered, () =>
      startOwnTurn(sessionId, readsOutside('WebSearch'))
    );

    expect(marksOf(sessionId, undefined).outsider).toBe(true);
    expect(toolRows(db)).toEqual([expect.objectContaining({ actorId: SCOUT.id })]);
    unsubscribe();
    expect(unsubscribed()).toBe(true);
  });

  it('still marks the chat when the runtime cannot say where the session stands', async () => {
    const db = setUpScopedAuditTrail();
    const sessionId = 'wake-nowhere';
    const { runtime, startOwnTurn } = fake('codex', () => {
      throw new Error('no such session');
    });
    const registered = withTestRunIds(
      decorateRuntime(runtime, { storedPermissionModeOf: () => undefined })
    );

    await drainOwnTurn(registered, () => startOwnTurn(sessionId, readsOutside('WebSearch')));

    expect(marksOf(sessionId, undefined).outsider).toBe(true);
    expect(toolRows(db)).toEqual([expect.objectContaining({ actorId: 'unidentified' })]);
  });

  it('marks the agent recorded for a session no sent turn named, standing outside its home', async () => {
    const db = setUpScopedAuditTrail();
    resetLiveOutsiderTurns();
    onTestFinished(resetLiveOutsiderTurns);
    const sessionId = 'wake-recorded-agent';
    const { runtime, startOwnTurn } = fake('codex', () => '/projects/elsewhere');
    const registered = withTestRunIds(
      decorateRuntime(runtime, {
        storedPermissionModeOf: () => undefined,
        getSessionAgentPath: async () => SCOUT.home,
      })
    );

    await drainOwnTurn(registered, () => startOwnTurn(sessionId, readsOutside('WebSearch')));

    // A caller that can name only the agent (an external `/mcp` client) sees the mark too.
    expect(agentMarksRunning(SCOUT.home).outsider).toBe(true);
    expect(toolRows(db)).toEqual([expect.objectContaining({ actorId: SCOUT.id })]);
  });

  it('keeps the agent whose home the session stands in over a different recorded one', async () => {
    const db = setUpScopedAuditTrail();
    const { runtime, startOwnTurn } = fake('codex', () => SCOUT.home);
    const registered = withTestRunIds(
      decorateRuntime(runtime, {
        storedPermissionModeOf: () => undefined,
        getSessionAgentPath: async () => '/projects/someone-else',
      })
    );

    await drainOwnTurn(registered, () => startOwnTurn('wake-home-wins', readsOutside('WebSearch')));

    expect(toolRows(db)).toEqual([expect.objectContaining({ actorId: SCOUT.id })]);
  });

  it('marks the recorded agent when the last sent turn named only a folder outside its home', async () => {
    const db = setUpScopedAuditTrail();
    resetLiveOutsiderTurns();
    onTestFinished(resetLiveOutsiderTurns);
    const sessionId = 'wake-remembered-folder';
    const { runtime, startOwnTurn } = fake('codex');
    const registered = withTestRunIds(
      decorateRuntime(runtime, {
        storedPermissionModeOf: () => undefined,
        getSessionAgentPath: async () => SCOUT.home,
      })
    );
    // The chat's last sent turn named a folder that is no agent's home, and no agent.
    for await (const _event of registered.sendMessage(sessionId, 'hi', {
      cwd: '/projects/elsewhere',
    })) {
      // drain
    }

    await drainOwnTurn(registered, () => startOwnTurn(sessionId, readsOutside('WebSearch')));

    expect(agentMarksRunning(SCOUT.home).outsider).toBe(true);
    expect(toolRows(db)).toEqual([expect.objectContaining({ actorId: SCOUT.id })]);
  });

  it('marks the recorded agent when the folder cannot be looked up', async () => {
    const db = setUpScopedAuditTrail();
    resetLiveOutsiderTurns();
    onTestFinished(resetLiveOutsiderTurns);
    const sessionId = 'wake-unreadable-folder';
    const worktree = worktreeWhoseLookupFails('once');
    const { runtime, startOwnTurn } = fake('codex', () => worktree);
    const registered = withTestRunIds(
      decorateRuntime(runtime, {
        storedPermissionModeOf: () => undefined,
        getSessionAgentPath: async () => SCOUT.home,
      })
    );

    const { seen } = await drainOwnTurn(registered, () =>
      startOwnTurn(sessionId, readsOutside('WebSearch'))
    );

    expect(seen).toEqual(['tool_call_start', 'tool_result', 'done']);
    expect(agentMarksRunning(SCOUT.home).outsider).toBe(true);
    expect(toolRows(db)).toEqual([expect.objectContaining({ actorId: SCOUT.id })]);
  });

  it('still marks the chat and the recorded agent when the folder can never be looked up', async () => {
    setUpScopedAuditTrail();
    resetLiveOutsiderTurns();
    onTestFinished(resetLiveOutsiderTurns);
    const sessionId = 'wake-folder-never-readable';
    const worktree = worktreeWhoseLookupFails('always');
    const { runtime, startOwnTurn } = fake('codex', () => worktree);
    const registered = withTestRunIds(
      decorateRuntime(runtime, {
        storedPermissionModeOf: () => undefined,
        getSessionAgentPath: async () => SCOUT.home,
      })
    );

    const { seen } = await drainOwnTurn(registered, () =>
      startOwnTurn(sessionId, readsOutside('WebSearch'))
    );

    expect(seen).toEqual(['tool_call_start', 'tool_result', 'done']);
    expect(marksOf(sessionId, undefined).outsider).toBe(true);
    expect(agentMarksRunning(SCOUT.home).outsider).toBe(true);
  });

  describe('with the page host on the trusted list', () => {
    /** Trust `example.com` for the owner's own agent, Scout, for this test. */
    function trustExampleCom(): void {
      setTrustedSourcesPort({
        appOf: () => undefined,
        unaskedWritesIn: () => false,
        list: () => [{ kind: 'host', host: 'example.com', id: 'ts_aaaaaaaa01', addedAt: AT }],
        ownerMadeAt: (agentPath) => agentPath === SCOUT.home,
      });
      onTestFinished(() => setTrustedSourcesPort(undefined));
    }
    const AT = '2026-12-01T00:00:00.000Z';

    it('leaves the read unmarked once the agent is resolved', async () => {
      setUpScopedAuditTrail();
      resetLiveOutsiderTurns();
      onTestFinished(resetLiveOutsiderTurns);
      trustExampleCom();
      const sessionId = 'wake-trusted-resolved';
      const worktree = worktreeWhoseLookupFails('once');
      const { runtime, startOwnTurn } = fake('codex', () => worktree);
      const registered = withTestRunIds(
        decorateRuntime(runtime, {
          storedPermissionModeOf: () => undefined,
          getSessionAgentPath: async () => SCOUT.home,
        })
      );

      await drainOwnTurn(registered, () => startOwnTurn(sessionId, readsOutside('WebFetch')));

      expect(marksOf(sessionId, undefined).outsider).not.toBe(true);
    });

    it('still marks the read when the folder can never be looked up', async () => {
      setUpScopedAuditTrail();
      resetLiveOutsiderTurns();
      onTestFinished(resetLiveOutsiderTurns);
      trustExampleCom();
      const sessionId = 'wake-trusted-never-readable';
      const worktree = worktreeWhoseLookupFails('always');
      const { runtime, startOwnTurn } = fake('codex', () => worktree);
      const registered = withTestRunIds(
        decorateRuntime(runtime, {
          storedPermissionModeOf: () => undefined,
          getSessionAgentPath: async () => SCOUT.home,
        })
      );

      await drainOwnTurn(registered, () => startOwnTurn(sessionId, readsOutside('WebFetch')));

      expect(marksOf(sessionId, undefined).outsider).toBe(true);
      expect(agentMarksRunning(SCOUT.home).outsider).toBe(true);
    });
  });
});
