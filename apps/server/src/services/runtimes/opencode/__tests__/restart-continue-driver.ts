/**
 * OpenCode's driver for the conformance case "a turn a restart cut short is
 * continued" (spec `turns-survive-restarts` §7.2, DOR-5226).
 *
 * The sidecar is mocked here, so this proves DorkOS's side only. The real
 * program's side was measured on OpenCode 1.19.3 (`opencode serve`) and is
 * recorded in the spec's §7.6: after a kill in the middle of a shell call the
 * stored tool part stays `running`, and the next prompt to the SAME OpenCode
 * session hands that call to the model as "[Tool execution was interrupted]",
 * so the agent can check what it had done and carry on.
 *
 * What DorkOS must do is the one thing the measured run relied on: after a
 * restart, the next turn is prompted into the cut turn's OpenCode session,
 * never into a new one. The binding (DorkOS session to `ses_…` id) is written
 * to `opencode_sessions` the moment the session is created, and a fresh
 * runtime on the same database hydrates it (`sessions/session-map.ts`). The
 * fake sidecar here keeps its sessions "on disk" across the restart, as
 * OpenCode's own store does, and answers the continuation only when the fresh
 * runtime prompted the cut session and created none; a soft assertion says
 * what went wrong when it did not, and the silent continuation fails the suite.
 *
 * @module services/runtimes/opencode/__tests__/restart-continue-driver
 */
import type { GlobalEvent, OpencodeClient } from '@opencode-ai/sdk';
import type { RuntimeConformanceOpts } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { expect, onTestFinished } from 'vitest';
import { TurnEventQueue } from '../events/global-event-hub.js';
import type { OpenCodeWireEvent } from '../events/event-mapper.js';
import { OpenCodeRuntime } from '../opencode-runtime.js';
import { OpenCodeSessionMap } from '../sessions/session-map.js';
import { makeConformanceClient } from './conformance-client.js';
import {
  assistantMessage,
  globalEvent,
  messageUpdated,
  partDelta,
  partUpdated,
  serverConnected,
  sessionIdle,
  sessionInfo,
  statusEvent,
  textPart,
  toolPart,
  toolStateCompleted,
  toolStatePending,
  toolStateRunning,
} from './opencode-sse-fixtures.js';

/** The shell step the cut turn finishes before the kill. */
const CUT_COMMAND = { command: 'echo step1 >> notes.txt' };
/** The shell step the kill lands in the middle of. */
const KILLED_COMMAND = { command: 'echo step2 >> notes.txt' };
/** What the continuation answers once it is in the cut session. */
const CONTINUATION_ANSWER = 'step 1 is done and step 2 was cut; carrying on with step 2';

/** The suite's driver shape for a runtime that continues a cut turn. */
type RestartContinueDriver = NonNullable<RuntimeConformanceOpts['restartContinueTurn']>;

/** One OpenCode session in the sidecar's own store, which outlives a kill. */
interface StoredSession {
  directory: string;
  /** The tool calls of the session's turns, by call id, in their last state. */
  tools: Map<string, 'running' | 'completed'>;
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

/** The cut turn: one shell call ends, the next starts, and the kill comes first. */
function cutTurn(ocId: string): OpenCodeWireEvent[] {
  return [
    statusEvent(ocId, { type: 'busy' }),
    messageUpdated(assistantMessage(ocId)),
    partUpdated(toolPart(ocId, 'call_cut1', 'bash', toolStatePending(CUT_COMMAND))),
    partUpdated(toolPart(ocId, 'call_cut1', 'bash', toolStateRunning(CUT_COMMAND))),
    partUpdated(toolPart(ocId, 'call_cut1', 'bash', toolStateCompleted(CUT_COMMAND, ''))),
    partUpdated(toolPart(ocId, 'call_cut2', 'bash', toolStateRunning(KILLED_COMMAND))),
  ];
}

/** A finished turn that says `text`, or nothing at all when it is undefined. */
function answerTurn(ocId: string, text: string | undefined): OpenCodeWireEvent[] {
  const messageID = 'msg_0003';
  const said =
    text === undefined
      ? []
      : [
          partUpdated(textPart(ocId, 'prt_continue', '', { messageID })),
          partDelta(ocId, 'prt_continue', text, { messageID }),
          partUpdated(textPart(ocId, 'prt_continue', text, { messageID, end: true })),
        ];
  return [
    statusEvent(ocId, { type: 'busy' }),
    messageUpdated(assistantMessage(ocId, { id: messageID })),
    ...said,
    messageUpdated(assistantMessage(ocId, { id: messageID, completed: true })),
    statusEvent(ocId, { type: 'idle' }),
    sessionIdle(ocId),
  ];
}

/**
 * OpenCode's driver: two runtimes on one settings database, each with its own
 * fake sidecar process over one shared session store. The first process runs
 * the cut turn; the restart drops it with the old server, and the fresh
 * runtime's process starts with nothing but what the store kept.
 */
export function openCodeRestartDriver(): RestartContinueDriver {
  let db: ReturnType<typeof createTestDb> | undefined;
  let store = new Map<string, StoredSession>();
  let cutOcId: string | undefined;

  const sharedDb = (): ReturnType<typeof createTestDb> => {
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

  /**
   * One sidecar process. `prompted` decides each turn from the session the
   * prompt went to and whether this process created a session itself.
   */
  const sidecar = (
    prompted: (ocId: string, createdHere: string[]) => OpenCodeWireEvent[]
  ): OpencodeClient => {
    const client = makeConformanceClient([], '/unused');
    const streams: TurnEventQueue<GlobalEvent>[] = [];
    const createdHere: string[] = [];
    const infoOf = (id: string) => {
      const stored = store.get(id);
      return stored ? { data: sessionInfo(id, stored.directory) } : { error: { name: 'NotFound' } };
    };
    client.global.event.mockImplementation(async (options?: { signal?: AbortSignal }) => {
      const queue = new TurnEventQueue<GlobalEvent>();
      options?.signal?.addEventListener('abort', () => queue.end(), { once: true });
      queue.push(globalEvent('/', serverConnected()));
      streams.push(queue);
      return { stream: queue };
    });
    client.session.create.mockImplementation((async (opts: { query: { directory: string } }) => {
      const id = `ses_restart${String(store.size + 1).padStart(4, '0')}`;
      store.set(id, { directory: opts.query.directory, tools: new Map() });
      createdHere.push(id);
      return { data: sessionInfo(id, opts.query.directory) };
    }) as never);
    client.session.get.mockImplementation((async (opts: { path: { id: string } }) =>
      infoOf(opts.path.id)) as never);
    client.session.promptAsync.mockImplementation((async (opts: { path: { id: string } }) => {
      const ocId = opts.path.id;
      const stored = store.get(ocId);
      if (!stored) return { error: { name: 'NotFound' } };
      for (const event of prompted(ocId, createdHere)) {
        if (event.type === 'message.part.updated' && event.properties.part.type === 'tool') {
          const { callID, state } = event.properties.part;
          stored.tools.set(callID, state.status === 'completed' ? 'completed' : 'running');
        }
        for (const queue of streams) queue.push(globalEvent(stored.directory, event));
      }
      return {};
    }) as never);
    return client as unknown as OpencodeClient;
  };

  const build = (client: OpencodeClient): OpenCodeRuntime =>
    new OpenCodeRuntime({
      provider: { getClient: async () => client, peekClient: () => client },
      sessionMap: new OpenCodeSessionMap(sharedDb()),
    });

  /** Answers only in the cut session, prompted by a process that created none. */
  const continuation = (ocId: string, createdHere: string[]): OpenCodeWireEvent[] => {
    const problems: string[] = [];
    if (createdHere.length > 0) {
      problems.push(
        `the fresh runtime created OpenCode session ${createdHere.join(', ')} instead of finding the cut one in its stored binding`
      );
    }
    if (ocId !== cutOcId) {
      problems.push(
        `the continuation was prompted into OpenCode session ${ocId}, not the cut session ${String(cutOcId)}`
      );
    }
    // OpenCode's own side, as measured: the killed call is still `running`
    // in the store, and the next prompt hands it to the model as interrupted.
    if (store.get(ocId)?.tools.get('call_cut2') !== 'running') {
      problems.push('the session prompted holds no shell call the kill left running');
    }
    return answerTurn(ocId, noteProblems(problems) ? CONTINUATION_ANSWER : undefined);
  };

  return {
    start: () => {
      store = new Map();
      cutOcId = undefined;
      return build(
        sidecar((ocId) => {
          cutOcId = ocId;
          return cutTurn(ocId);
        })
      );
    },
    // The restart: the old sidecar dies with the old server, and a new
    // process starts over the same on-disk store.
    restart: () => build(sidecar(continuation)),
  };
}
