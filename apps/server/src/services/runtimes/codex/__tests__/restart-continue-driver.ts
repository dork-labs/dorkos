/**
 * Codex's drivers for the conformance case "a turn a restart cut short is
 * continued" (spec `turns-survive-restarts` §7.2, DOR-5225).
 *
 * Codex is mocked here, so these prove DorkOS's side only. The real binary's
 * side was measured on Codex CLI 0.163.0 and is recorded in the spec's §7.6:
 * after a kill the rollout ends at the cut call with no output, and a resume
 * of that thread let the agent check what it had done and carry on.
 *
 * What DorkOS must do is the one thing the measured run relied on: after a
 * restart, the next turn goes to the SAME thread, loaded again from its
 * rollout, never to a new conversation. The binding (session to thread id and
 * cwd) is written to `codex_threads` the moment the thread is known, so a
 * fresh runtime on the same database finds it. Each driver's fake Codex
 * answers the continuation only when that happened, and a soft assertion says
 * what went wrong when it did not; a silent continuation fails the suite.
 *
 * - {@link codexAppServerRestartDriver}: the production transport. The fake
 *   app-server's home is the disk, so the rollout outlives the killed process,
 *   and the fresh runtime's new process must load the thread with
 *   `thread/resume` (`app-server/thread-loader.ts`), not `thread/start`.
 * - {@link codexExecRestartDriver}: the scripted exec transport the other
 *   conformance run uses. Its fake client must be asked to `resumeThread` the
 *   cut thread's id, not to `startThread`.
 *
 * @module services/runtimes/codex/__tests__/restart-continue-driver
 */
import type { Codex, ThreadEvent } from '@openai/codex-sdk';
import type { RuntimeConformanceOpts } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { expect, onTestFinished } from 'vitest';
import { CodexAppServerPool } from '../app-server/process-pool.js';
import { CodexRuntime } from '../codex-runtime.js';
import { CodexThreadMap } from '../thread-map.js';
import { AppServerCodexTransport } from '../transport/app-server-transport.js';
import {
  agentMessageItem,
  codexItemCompleted,
  codexItemStarted,
  codexThreadStarted,
  codexTurnCompleted,
  codexTurnStarted,
  commandExecutionItem,
  makeMockThread,
} from './codex-scenarios.js';
import { FakeAppServerHost, type FakeTurnScript } from './fake-app-server.js';
import { ScriptedCodexTransport } from './fixtures/scripted-transport.js';

/** The shell step the cut turn finishes before the kill. */
const CUT_COMMAND = 'echo step1 >> notes.txt';
/** What the continuation answers once it is on the cut thread. */
const CONTINUATION_ANSWER = 'step 1 is done; carrying on with step 2';
/** The Codex home the app-server driver runs on. */
const HOME = '/fake/restart/person';

/** The suite's driver shape for a runtime that continues a cut turn. */
type RestartContinueDriver = NonNullable<RuntimeConformanceOpts['restartContinueTurn']>;

/** A database both instances share, as a restarted server reopens the same one. */
function sharedDb(): () => ReturnType<typeof createTestDb> {
  let db: ReturnType<typeof createTestDb> | undefined;
  return () => {
    if (!db) {
      const opened = createTestDb();
      db = opened;
      onTestFinished(() => {
        opened.$client.close();
        db = undefined;
      });
    }
    return db;
  };
}

/**
 * Report what the continuation found wrong, softly, so the case names it.
 *
 * @param problems - One sentence per problem; empty when the turn may answer.
 */
function noteProblems(problems: string[]): boolean {
  expect.soft(problems, 'what the continuation needed from DorkOS').toEqual([]);
  return problems.length === 0;
}

/**
 * Codex's driver on the app-server transport, the one production runs.
 *
 * Both runtimes share one settings database and one fake host, whose homes
 * are the disk. The restart kills the first process, so the fresh runtime's
 * pool spawns a new one that has nothing loaded.
 */
export function codexAppServerRestartDriver(): RestartContinueDriver {
  const db = sharedDb();
  let host: FakeAppServerHost | undefined;
  let cutThreadId: string | undefined;

  const build = (): CodexRuntime => {
    const pool = new CodexAppServerPool({ spawn: host!.spawn, timing: { shutdownStepMs: 10 } });
    onTestFinished(() => pool.shutdown());
    const transport = new AppServerCodexTransport({
      pool,
      mountTargets: false,
      connectorTools: () => undefined,
      creditsRelay: () => undefined,
      environment: {
        person: () => ({ PATH: '/usr/bin', CODEX_HOME: HOME }),
        credits: () => ({ PATH: '/usr/bin', CODEX_HOME: HOME }),
      },
      stopAckMs: 3_000,
    });
    return new CodexRuntime({
      threadMap: new CodexThreadMap(db()),
      resolveBinary: async () => '/opt/codex',
      transport,
    });
  };

  /** One shell step that finishes, then a turn that never ends: the kill comes first. */
  const cutTurn: FakeTurnScript = async (ctx) => {
    cutThreadId = ctx.turn.threadId;
    const item = {
      type: 'commandExecution',
      id: 'cmd-restart-cut',
      command: CUT_COMMAND,
      cwd: String(ctx.params.cwd ?? '/project'),
      processId: null,
      source: 'agent',
      status: 'inProgress',
      commandActions: [{ type: 'unknown', command: CUT_COMMAND }],
      aggregatedOutput: null,
      exitCode: null,
      durationMs: null,
    };
    ctx.emit('item/started', { item, startedAtMs: Date.now() });
    ctx.emit('item/completed', {
      item: { ...item, status: 'completed', exitCode: 0, aggregatedOutput: '', durationMs: 5 },
    });
    await new Promise(() => {});
  };

  /** Answers only on the cut thread, loaded again from its rollout by `thread/resume`. */
  const continuation: FakeTurnScript = (ctx) => {
    const problems: string[] = [];
    const resumed = ctx.server.requestsOf('thread/resume').map((params) => params.threadId);
    if (ctx.server.requestsOf('thread/start').length > 0) {
      problems.push('the fresh process started a new thread instead of resuming the cut one');
    }
    if (ctx.turn.threadId !== cutThreadId || !resumed.includes(cutThreadId)) {
      problems.push(
        `the continuation ran on thread ${ctx.turn.threadId}, not on the cut thread ${String(cutThreadId)} loaded with thread/resume`
      );
    }
    if (noteProblems(problems)) ctx.agentMessage(CONTINUATION_ANSWER);
    ctx.complete('completed');
  };

  return {
    start: () => {
      host = new FakeAppServerHost();
      cutThreadId = undefined;
      host.home(HOME).defaultScript = cutTurn;
      return build();
    },
    restart: () => {
      // The restart: every Codex process of the old server dies with it.
      for (const server of host!.processes) server.kill('SIGKILL');
      host!.home(HOME).defaultScript = continuation;
      return build();
    },
  };
}

/** The thread id the exec driver's fake Codex mints for the cut turn. */
const EXEC_CUT_THREAD = 'codex-thread-restart-cut';

/**
 * Codex's driver on the scripted exec transport. Its fake client stands in
 * for `codex exec`: `startThread` runs the cut turn, and the continuation
 * answers only through `resumeThread` of the cut thread's id.
 */
export function codexExecRestartDriver(): RestartContinueDriver {
  const db = sharedDb();
  const build = (client: () => unknown): CodexRuntime =>
    new CodexRuntime({
      transport: new ScriptedCodexTransport(client as () => Codex),
      threadMap: new CodexThreadMap(db()),
      resolveBinary: async () => '/bin/codex',
    });

  const cutTurn: ThreadEvent[] = [
    codexThreadStarted(EXEC_CUT_THREAD),
    codexTurnStarted(),
    codexItemStarted(commandExecutionItem('cmd-restart-cut', { command: CUT_COMMAND })),
    codexItemCompleted(
      commandExecutionItem('cmd-restart-cut', {
        command: CUT_COMMAND,
        status: 'completed',
        exitCode: 0,
      })
    ),
    // Never reached: the suite stops reading at the tool result, as a kill would.
    codexItemCompleted(agentMessageItem('msg-cut', 'all three steps done')),
    codexTurnCompleted(),
  ];
  const answer = (text: string | undefined, threadId: string): ThreadEvent[] => [
    codexThreadStarted(threadId),
    codexTurnStarted(),
    ...(text === undefined ? [] : [codexItemCompleted(agentMessageItem('msg-continue', text))]),
    codexTurnCompleted(),
  ];

  return {
    start: () =>
      build(() => ({
        startThread: () => makeMockThread(cutTurn, EXEC_CUT_THREAD),
        resumeThread: (id: string) => makeMockThread(answer(undefined, id), id),
      })),
    restart: () =>
      build(() => ({
        startThread: () => {
          noteProblems(['the fresh instance started a new thread instead of resuming the cut one']);
          return makeMockThread(answer(undefined, 'codex-thread-new'), 'codex-thread-new');
        },
        resumeThread: (id: string) => {
          const resumed = noteProblems(
            id === EXEC_CUT_THREAD
              ? []
              : [`the fresh instance resumed thread ${id}, not the cut thread ${EXEC_CUT_THREAD}`]
          );
          return makeMockThread(answer(resumed ? CONTINUATION_ANSWER : undefined, id), id);
        },
      })),
  };
}
