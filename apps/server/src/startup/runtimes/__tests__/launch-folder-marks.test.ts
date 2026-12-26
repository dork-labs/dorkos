/**
 * A turn's rules object is built for the agent its launch runs as (C23b part 3): the folder
 * is the runtime's own answer, its default included, through the registration seam as boot wires it.
 * Each runtime here is the real one with only its network edge scripted. Claude Code's gates are
 * driven end to end in `sessions/__tests__/staged-note-launch.test.ts`.
 *
 * @vitest-environment node
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import { createTestDb } from '@dorkos/test-utils/db';
import { testRunOpts, throughTestSeam } from '../../../__tests__/setup/turn-rules-wiring.js';
import { DEFAULT_CWD } from '../../../lib/resolve-root.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../services/core/agent-identity/__tests__/agent-home-fixture.js';
import { initConfigManager } from '../../../services/core/config-manager.js';
import { resetLiveOutsiderTurns } from '../../../services/core/turn-power/live-outsider-turns.js';
import { noteSwitchRead } from '../../../services/core/turn-power/mark-record/switch-reads.js';
import { resetRunningTurnMarks } from '../../../services/core/turn-power/running-turn-marks.js';
import { launchHomeOf } from '../../../services/core/turn-power/turn-rules/launch-home.js';
import { CodexRuntime } from '../../../services/runtimes/codex/codex-runtime.js';
import { CodexThreadMap } from '../../../services/runtimes/codex/thread-map.js';
import type { CodexTransport } from '../../../services/runtimes/codex/transport/index.js';
import { makeRuntime } from '../../../services/runtimes/doe/__tests__/runtime-fixture.js';
import { sessionIdle } from '../../../services/runtimes/opencode/__tests__/opencode-sse-fixtures.js';
import { scriptedSidecar } from '../../../services/runtimes/opencode/__tests__/tool-turn/sidecar.js';
import { OpenCodeRuntime } from '../../../services/runtimes/opencode/opencode-runtime.js';
import { turnSetupHold } from '../../../services/runtimes/shared/policy/turn-marks-held.js';
import { TestModeRuntime } from '../../../services/runtimes/test-mode/test-mode-runtime.js';
import { resetTurnRules } from '../../../services/session/turn-port/turn-rules/holder.js';

let scratch: string;
/** An agent's home, and another's. */
let wren: string;
let finch: string;
/** Where the scripted edge says each turn was launched. */
let launched: string[];

beforeEach(() => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'launch-folder-')));
  [wren, finch] = [path.join(scratch, 'wren'), path.join(scratch, 'finch')];
  for (const dir of [wren, finch, path.join(scratch, 'dork')]) fs.mkdirSync(dir);
  vi.stubEnv('DORK_HOME', path.join(scratch, 'dork'));
  vi.stubEnv('CODEX_HOME', path.join(scratch, 'codex'));
  initConfigManager(path.join(scratch, 'dork'));
  registerTestHomes([wren, finch, DEFAULT_CWD]);
  launched = [];
});
afterEach(() => {
  resetTurnRules();
  resetRunningTurnMarks();
  resetLiveOutsiderTurns();
  clearTestHomes();
  vi.unstubAllEnvs();
  fs.rmSync(scratch, { recursive: true, force: true });
});

function codex(defaultCwd: string, threadMap = new CodexThreadMap(createTestDb())): AgentRuntime {
  return new CodexRuntime({
    threadMap,
    defaultCwd,
    resolveBinary: async () => '/opt/codex',
    transport: {
      kind: 'app-server',
      capabilities: {},
      async *runTurn(request) {
        launched.push(request.cwd);
        yield { type: 'done', data: { sessionId: request.sessionId } };
      },
      interrupt: async () => ({ outcome: 'acked', runtime: 'codex' }),
      shutdown: async () => {},
    } as CodexTransport,
  });
}

const directoryOf = (created: unknown) =>
  (created as { query: { directory: string } }).query.directory;

function openCode(): AgentRuntime {
  const sidecar = scriptedSidecar(wren);
  sidecar.client.session.promptAsync.mockImplementation(async (...sent: unknown[]) => {
    const { path: at } = sent[0] as { path: { id: string } };
    launched.push(...sidecar.client.session.create.mock.calls.flat().map(directoryOf));
    sidecar.emit(sessionIdle(at.id));
    return {};
  });
  const provider = { getClient: async () => sidecar.sdk, peekClient: () => null };
  return new OpenCodeRuntime({ provider, modelDirectory: wren });
}

/** Each runtime whose default folder is an agent's home, and that home. */
const RUNTIMES: Record<string, () => { bare: AgentRuntime; home: string; chat?: string }> = {
  codex: () => ({ bare: codex(wren), home: wren }),
  'codex, in a chat its saved thread places': () => {
    const [chat, threads] = [randomUUID(), new CodexThreadMap(createTestDb())];
    threads.setThreadId(chat, 'thread-made-up', wren);
    return { bare: codex(finch, threads), home: wren, chat };
  },
  opencode: () => ({ bare: openCode(), home: wren }),
  doe: () => ({ bare: makeRuntime({ defaultCwd: wren }), home: wren }),
  'test-mode': () => ({ bare: new TestModeRuntime(), home: DEFAULT_CWD }),
};

/** Send one turn through the seam; what a gate the switch never lifts reads as it runs. */
async function holdInTurn(bare: AgentRuntime, chat: string, opts: MessageOpts = {}) {
  const run = testRunOpts(opts);
  let hold: ReturnType<typeof turnSetupHold> | 'no event' = 'no event';
  for await (const _event of throughTestSeam(bare).sendMessage(chat, 'hello', run)) {
    if (hold === 'no event') hold = turnSetupHold({ ids: [chat], runId: run.runId });
  }
  return hold;
}

describe.each(Object.entries(RUNTIMES))(
  'a turn sent with no folder goes by the folder it launches in: %s',
  (_name, make) => {
    it('counts that agent’s other chats', async () => {
      const { bare, home, chat = randomUUID() } = make();
      expect(await holdInTurn(bare, chat)).toBeUndefined();
      expect(launchHomeOf(chat)?.home).toBe(home);
      noteSwitchRead(randomUUID(), home, 'off');
      expect(await holdInTurn(bare, chat)).toBe('mark');
      expect(new Set(launched)).toEqual(new Set(launched.length > 0 ? [home] : []));
      expect(bare.getSessionCwd?.(chat) ?? home).toBe(home);
    });
  }
);

describe('who a turn launched as', () => {
  it('is the one agent its folder and its dispatch both name', async () => {
    const chat = randomUUID();
    await holdInTurn(codex(wren), chat, { cwd: finch, forAgent: wren });
    expect(launchHomeOf(chat)).toEqual({ readers: [undefined] });
    const other = randomUUID();
    await holdInTurn(codex(finch), other, { cwd: wren, forAgent: wren });
    expect(launchHomeOf(other)).toEqual({ home: wren, readers: [wren] });
  });

  it('is left to the chat’s own record in a Codex turn whose folder and dispatch name no agent', async () => {
    const chat = randomUUID();
    await holdInTurn(codex(wren), chat, { cwd: scratch });
    expect(launchHomeOf(chat)).toEqual({ readers: [undefined], byRecord: true });
  });

  it('keeps every reader of a Codex chat, whose commands can finish in a later turn', async () => {
    const [chat, bare] = [randomUUID(), codex(wren)];
    await holdInTurn(bare, chat);
    await holdInTurn(bare, chat, { cwd: finch });
    expect(launchHomeOf(chat)).toEqual({ home: finch, readers: [wren, undefined, finch] });
  });
});
