/**
 * Claude Code's driver for the conformance case "a turn a restart cut short is
 * continued" (spec `turns-survive-restarts` §7.2, DOR-5229).
 *
 * The SDK is mocked, so this proves DorkOS's side only. The real CLI's side was
 * measured on CLI 2.1.304 and is recorded in the spec's §7.6: after a kill, the
 * transcript ends at the cut tool call, and `--resume` writes a result for it
 * that says its outcome is unknown, so the agent checks before it carries on.
 *
 * What the mocked SDK stands in for here is the one thing DorkOS relies on: the
 * CLI writes its JSONL transcript AS the turn runs. The cut turn writes each
 * line just before it hands the message over, so a turn abandoned after its
 * tool result leaves exactly the lines it got to. The continuation then answers
 * only when DorkOS did its part: the fresh instance resumed that same
 * conversation (`resume` is the chat's id), and the chat's history, read
 * through the fresh instance, holds the cut turn's tool call and its result.
 * Either one missing makes the continuation silent, which the suite fails, and
 * a soft assertion names which one.
 *
 * @module services/runtimes/claude-code/__tests__/restart-continue-driver
 */
import type { query, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { RuntimeConformanceOpts } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { appendFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, onTestFinished, type MockedFunction } from 'vitest';
import { RuntimeRegistry } from '../../../core/runtime-registry.js';
import { ClaudeCodeRuntime } from '../claude-code-runtime.js';
import { projectSlug } from '../sessions/project-slug.js';
import { sdkSimpleText, wrapSdkQuery } from './sdk-scenarios.js';

/** The one tool call the cut turn makes. */
const CUT_TOOL_ID = 'toolu_restart_cut';
/** What that tool call returned before the kill. */
const CUT_TOOL_RESULT = 'step1 written';
/** What the continuation answers once it has resumed the cut conversation. */
const CONTINUATION_ANSWER = 'step 1 is done; carrying on with step 2';

/** The suite's driver shape for a runtime that continues a cut turn. */
type RestartContinueDriver = NonNullable<RuntimeConformanceOpts['restartContinueTurn']>;

/** The options DorkOS hands `query()`, as far as this driver reads them. */
type QueryOptions = { cwd?: string; resume?: string };

/**
 * Build Claude Code's {@link RestartContinueDriver}.
 *
 * Both instances share one settings database, as a restarted server reopens
 * the same one, and one Claude account folder, where the transcript lives.
 *
 * @param mockedQuery - The suite's mocked SDK `query`.
 * @param accountRoot - The suite's hermetic Claude account folder.
 */
export function claudeCodeRestartDriver(
  mockedQuery: MockedFunction<typeof query>,
  accountRoot: () => string
): RestartContinueDriver {
  let db: ReturnType<typeof createTestDb> | undefined;
  const build = (): ClaudeCodeRuntime => {
    const runtime = new ClaudeCodeRuntime('/tmp/dorkos-conformance', '/projects/conformance');
    const owner = new RuntimeRegistry();
    owner.setDb(db!);
    runtime.setSessionSettings(owner);
    return runtime;
  };
  const transcriptOf = (options: QueryOptions, sessionId: string): string => {
    const file = join(
      accountRoot(),
      'projects',
      projectSlug(options.cwd ?? ''),
      `${sessionId}.jsonl`
    );
    mkdirSync(dirname(file), { recursive: true });
    onTestFinished(() => rmSync(file, { force: true }));
    return file;
  };

  return {
    start: (sessionId) => {
      const opened = createTestDb();
      db = opened;
      onTestFinished(() => {
        opened.$client.close();
      });
      mockedQuery.mockImplementation(({ prompt, options }) => {
        const file = transcriptOf(options as QueryOptions, sessionId);
        return wrapSdkQuery(
          cutTurn(sessionId, typeof prompt === 'string' ? prompt : 'conformance ping', (line) =>
            appendFileSync(file, JSON.stringify(line) + '\n')
          )
        ) as unknown as ReturnType<typeof query>;
      });
      return build();
    },
    restart: (sessionId) => {
      const fresh = build();
      mockedQuery.mockImplementation(
        ({ options }) =>
          wrapSdkQuery(
            continuation(fresh, sessionId, options as QueryOptions)
          ) as unknown as ReturnType<typeof query>
      );
      return fresh;
    },
  };
}

/**
 * The turn to cut: one Bash call and its result, each written to the
 * transcript just before it is handed over. Its closing text and result come
 * after, and the suite never reads that far.
 *
 * @param sessionId - The chat, which a new conversation launches under.
 * @param prompt - What the turn was sent.
 * @param write - Appends one transcript line.
 */
async function* cutTurn(
  sessionId: string,
  prompt: string,
  write: (line: object) => void
): AsyncGenerator<SDKMessage> {
  const base = { session_id: sessionId, uuid: crypto.randomUUID(), parent_tool_use_id: null };
  write({ type: 'user', message: { role: 'user', content: prompt }, timestamp: stamp(0) });
  for await (const message of sdkSimpleText('', sessionId)) {
    // Only the `init`: this turn never reaches its closing result.
    yield message;
    break;
  }
  yield {
    ...base,
    type: 'stream_event',
    event: {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'tool_use', id: CUT_TOOL_ID, name: 'Bash', input: {} },
    },
  } as SDKMessage;
  const toolUse = {
    role: 'assistant',
    model: 'probe',
    content: [
      { type: 'tool_use', id: CUT_TOOL_ID, name: 'Bash', input: { command: 'echo step1' } },
    ],
  };
  write({ type: 'assistant', message: toolUse, timestamp: stamp(1) });
  yield { ...base, type: 'assistant', message: toolUse } as unknown as SDKMessage;
  const toolResult = {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: CUT_TOOL_ID, content: CUT_TOOL_RESULT }],
  };
  write({ type: 'user', message: toolResult, timestamp: stamp(2) });
  yield { ...base, type: 'user', message: toolResult } as unknown as SDKMessage;
  // Never reached: the suite stops reading at the tool result, as a kill would.
  yield* sdkSimpleText('all three steps done', sessionId);
}

/**
 * The continuation turn: it answers only when the fresh instance resumed the
 * cut conversation and the chat's history holds the cut tool call's result.
 *
 * @param fresh - The restarted instance, whose history is read.
 * @param sessionId - The chat.
 * @param options - What DorkOS handed `query()` for this turn.
 */
async function* continuation(
  fresh: ClaudeCodeRuntime,
  sessionId: string,
  options: QueryOptions
): AsyncGenerator<SDKMessage> {
  const problems: string[] = [];
  if (options.resume !== sessionId) {
    problems.push(
      `the fresh instance launched with resume=${String(options.resume)}, not the cut conversation ${sessionId}`
    );
  }
  const history = await fresh.getMessageHistory(options.cwd ?? '', sessionId);
  const cutCall = history
    .flatMap((message) => message.toolCalls ?? [])
    .find((call) => call.toolCallId === CUT_TOOL_ID);
  if (cutCall?.result !== CUT_TOOL_RESULT) {
    problems.push(`the chat's history does not hold the cut tool call's result`);
  }
  expect.soft(problems, 'what the continuation needed from DorkOS').toEqual([]);
  if (problems.length > 0) {
    yield* silentTurn(sessionId);
    return;
  }
  yield* sdkSimpleText(CONTINUATION_ANSWER, sessionId);
}

/**
 * A turn's `init` and closing result with nothing between: a turn that says nothing.
 *
 * @param sessionId - The chat.
 */
async function* silentTurn(sessionId: string): AsyncGenerator<SDKMessage> {
  for await (const message of sdkSimpleText('', sessionId)) {
    if (message.type !== 'stream_event') yield message;
  }
}

/**
 * A fixed transcript timestamp, one second apart per line.
 *
 * @param second - The line's offset.
 */
function stamp(second: number): string {
  return new Date(Date.UTC(2026, 10, 28, 12, 0, second)).toISOString();
}
