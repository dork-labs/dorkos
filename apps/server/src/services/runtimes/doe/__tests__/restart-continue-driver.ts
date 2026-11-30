/**
 * Doe's driver for the conformance case "a turn a restart cut short is
 * continued" (spec `turns-survive-restarts` §7.2, DOR-5227).
 *
 * The model is mocked here, so this proves DorkOS's side only. The real
 * engine's side was measured on OpenRouter and is recorded in the spec's
 * §7.6 (T19c): a process killed in the middle of a tool call leaves the call
 * stored with no result; the next turn's start stores an error result saying
 * its outcome is unknown (`packages/doe/src/interrupted-tool-calls.ts`), and
 * the agent checked what it had done, redid the cut step and finished.
 *
 * What DorkOS must do is the one thing the measured run relied on: after a
 * restart, the next turn runs on the cut conversation restored from Doe's own
 * durable model store (`models.sqlite` in the runtime's directory), never on a
 * new or empty one. Both instances here share one directory, as a restarted
 * server reopens the same files. The fake model answers the continuation only
 * when the history it is sent holds the cut call AND the stand-in error result
 * for it, and that result was stored; a soft assertion says what went wrong
 * when it did not, and the silent continuation fails the suite.
 *
 * @module services/runtimes/doe/__tests__/restart-continue-driver
 */
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Engine, EngineRequest, JsonValue, ModelMessage } from '@dorkos/doe';
import type { RuntimeConformanceOpts } from '@dorkos/test-utils';
import { expect, onTestFinished } from 'vitest';
import type { DoeRuntime } from '../doe-runtime.js';
import { makeRuntime } from './runtime-fixture.js';

/** The host tool the cut turn calls. */
const TOOL = 'run_step';
/** The call that finishes before the kill. */
const DONE_CALL = 'call_restart_step1';
/** The call the kill lands in the middle of, left with no result. */
const CUT_CALL = 'call_restart_step2';
/** How Doe's stand-in result for a cut call begins (`interrupted-tool-calls.ts`). */
const INTERRUPTED_PREFIX = '[Tool call interrupted:';
/** What the continuation answers once it has the cut conversation. */
const CONTINUATION_ANSWER = 'step 1 is done and step 2 was cut; checking it, then carrying on';

/** The suite's driver shape for a runtime that continues a cut turn. */
type RestartContinueDriver = NonNullable<RuntimeConformanceOpts['restartContinueTurn']>;

/**
 * Report what the continuation found wrong, softly, so the case names it.
 *
 * @param problems - One sentence per problem; empty when the turn may answer.
 */
function noteProblems(problems: string[]): boolean {
  expect.soft(problems, 'what the continuation needed from DorkOS').toEqual([]);
  return problems.length === 0;
}

/** An assistant message calling {@link TOOL} once, in Pi's stored shape. */
function toolCall(id: string, step: number): ModelMessage {
  return {
    role: 'assistant',
    content: [{ type: 'toolCall', id, name: TOOL, arguments: { step } }],
    stopReason: 'toolUse',
    timestamp: Date.now(),
  };
}

/** Where a stored or sent history holds the stand-in error result for the cut call, or -1. */
function interruptedResultAt(messages: readonly ModelMessage[]): number {
  return messages.findIndex((message) => {
    if (message.role !== 'toolResult' || message.toolCallId !== CUT_CALL) return false;
    const text = JSON.stringify(message.content ?? null);
    return message.isError === true && text.includes(INTERRUPTED_PREFIX);
  });
}

/** Whether a history holds the cut call itself. */
function holdsCutCall(messages: readonly ModelMessage[]): boolean {
  return messages.some(
    (message) =>
      message.role === 'assistant' &&
      Array.isArray(message.content) &&
      message.content.some(
        (block: JsonValue) =>
          !!block && typeof block === 'object' && !Array.isArray(block) && block.id === CUT_CALL
      )
  );
}

/**
 * The cut turn: step 1 runs and is answered, step 2 starts, and the kill
 * comes before its result. The engine's `abort` stands in for the kill: it
 * ends the run and writes nothing, as a dead process writes nothing.
 */
function cutEngine(): Engine {
  let kill: ((error: Error) => void) | undefined;
  return {
    run: async (request) => {
      await request.prepareRequest?.(request.messages, request.signal);
      const scope = request.context.scope;
      await request.onMessage(toolCall(DONE_CALL, 1));
      await request.onMessage({
        role: 'toolResult',
        toolCallId: DONE_CALL,
        toolName: TOOL,
        content: [{ type: 'text', text: 'step 1 done' }],
        isError: false,
        timestamp: Date.now(),
      });
      await request.onMessage(toolCall(CUT_CALL, 2));
      request.onEvent({ type: 'tool-start', scope, name: TOOL, callId: DONE_CALL });
      request.onEvent({
        type: 'tool-end',
        scope,
        name: TOOL,
        callId: DONE_CALL,
        result: { content: [{ type: 'text', text: 'step 1 done' }] },
      });
      request.onEvent({ type: 'tool-start', scope, name: TOOL, callId: CUT_CALL });
      return new Promise((_, reject) => {
        kill = reject;
      });
    },
    steer: () => 'queued',
    followUp: () => 'queued',
    abort: () => kill?.(new Error('The process was killed.')),
  };
}

/**
 * What the continuation's history lacks; empty when the fresh instance
 * restored the cut conversation and Doe stored the repair before new words.
 */
function continuationProblems(request: EngineRequest, stored: ModelMessage[]): string[] {
  const problems: string[] = [];
  if (!holdsCutCall(request.messages)) {
    problems.push(
      `the history sent holds no call ${CUT_CALL}, so the fresh instance did not restore the cut conversation from the store`
    );
  }
  const repaired = interruptedResultAt(request.messages);
  if (repaired < 0) {
    problems.push(`the history sent holds no interrupted error result for ${CUT_CALL}`);
  }
  const lastUser = request.messages.map((message) => message.role).lastIndexOf('user');
  if (repaired >= 0 && repaired > lastUser) {
    problems.push('the interrupted result comes after the continuation, not before it');
  }
  if (interruptedResultAt(stored) < 0) {
    problems.push(
      `the store holds no interrupted error result for ${CUT_CALL}, so it was not written`
    );
  }
  return problems;
}

/** The continuation: answers only when {@link continuationProblems} finds nothing. */
function continuationEngine(runtime: () => DoeRuntime, sessionId: () => string): Engine {
  return {
    run: async (request) => {
      await request.prepareRequest?.(request.messages, request.signal);
      const scope = request.context.scope;
      const stored = runtime()
        .sessions.models.restore(sessionId(), scope)
        .messages.map((record) => record.payload);
      if (!noteProblems(continuationProblems(request, stored)))
        return { messages: [], scope, stopReason: 'stop' };
      const message = { role: 'assistant', content: CONTINUATION_ANSWER };
      request.onEvent({ type: 'text', delta: CONTINUATION_ANSWER, scope });
      await request.onMessage(message);
      return { messages: [message], scope, stopReason: 'stop' };
    },
    steer: () => 'queued',
    followUp: () => 'queued',
    abort: () => {},
  };
}

/**
 * Doe's driver: two runtimes on one data directory, so the fresh one opens the
 * same SQLite model store the cut turn wrote. The restart stops the first
 * instance before building the second, since a dead process holds no lock on
 * the chat; the stop writes nothing to the model store.
 */
export function doeRestartDriver(): RestartContinueDriver {
  let directory = '';
  let first: DoeRuntime | undefined;
  let second: DoeRuntime | undefined;
  let session = '';

  return {
    start: (sessionId) => {
      session = sessionId;
      const made = mkdtempSync(path.join(os.tmpdir(), 'doe-restart-'));
      directory = made;
      onTestFinished(() => rmSync(made, { recursive: true, force: true }));
      first = makeRuntime({ directory, engineFactory: cutEngine });
      return first;
    },
    restart: async () => {
      await first!.shutdown();
      second = makeRuntime({
        directory,
        engineFactory: () =>
          continuationEngine(
            () => second!,
            () => session
          ),
      });
      return second;
    },
  };
}
