/**
 * A slash command that ran without the model loop: `/cost`, or a helper skill. Its answer is one
 * complete message with no stream deltas, and it may have none, so neither is a dead agent.
 *
 * @module services/runtimes/claude-code/sessions/__tests__/pump-turn-stream-command
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { StreamEvent } from '@dorkos/shared/types';
import { logger } from '../../../../../lib/logger.js';
import { withStallGuard } from '../../../../session/stall-guard.js';
import type { AgentSession } from '../../agent-types.js';
import { streamTurnWindow } from '../pump-turn-stream.js';
import { taskStartedMessage } from './fake-pump-query.js';

function answer(text: string, extra: Record<string, unknown> = {}): SDKMessage {
  return {
    type: 'assistant',
    message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }] },
    parent_tool_use_id: null,
    uuid: 'a-1',
    session_id: 'sdk-1',
    ...extra,
  } as unknown as SDKMessage;
}

function result(extra: Record<string, unknown> = {}): SDKMessage {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    num_turns: 0,
    uuid: 'r-1',
    session_id: 'sdk-1',
    ...extra,
  } as unknown as SDKMessage;
}

/** The turn stream of a window that holds `messages`, then ends or, with `hang`, says no more. */
function turnOf(messages: SDKMessage[], { hang = false } = {}): AsyncGenerator<StreamEvent> {
  const session: AgentSession = {
    sdkSessionId: 'sdk-1',
    lastActivity: Date.now(),
    permissionMode: 'default',
    hasStarted: true,
    pendingInteractions: new Map(),
    eventQueue: [],
  };
  return streamTurnWindow({
    sessionId: 'sess-command',
    session,
    window: {
      ids: ['msg-1'],
      origin: 'user',
      messages: {
        [Symbol.asyncIterator]: async function* () {
          yield* messages;
          if (hang) await new Promise(() => {});
        },
      },
    },
    opts: { cwd: '/mock/project', onSdkSessionRebind: async () => {} },
    meshAgentId: undefined,
  });
}

async function collect(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

const run = (messages: SDKMessage[]) => collect(turnOf(messages));

const errorsIn = (events: StreamEvent[]) => events.filter((event) => event.type === 'error');

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('a slash command that ran without the model loop', () => {
  it('shows its answer once and ends as a success', async () => {
    const events = await run([
      answer('steps 1 to 5 done', { local_command_source: '<local-command-stdout>…' }),
      result({ local_command: 'custom' }),
    ]);
    expect(events.filter((event) => event.type === 'text_delta')).toEqual([
      { type: 'text_delta', data: { text: 'steps 1 to 5 done' } },
    ]);
    expect(errorsIn(events)).toEqual([]);
    expect(events.at(-1)?.type).toBe('done');
  });

  it('ends as a success when it finished with nothing to say', async () => {
    expect(errorsIn(await run([result({ local_command: 'custom' })]))).toEqual([]);
  });

  it('still reports a command that failed, and a turn that just went silent', async () => {
    const failed = result({
      local_command: 'custom',
      subtype: 'error_during_execution',
      is_error: true,
      errors: ['the helper broke'],
    });
    expect(errorsIn(await run([failed]))).toHaveLength(1);
    expect(errorsIn(await run([result()]))).toHaveLength(1);
  });

  it('is ended with a clear message when its helper starts and then goes silent', async () => {
    const onStall = vi.fn(async () => ({ outcome: 'interrupted' }) as never);
    const silent = withStallGuard(turnOf([taskStartedMessage('helper-1', false)], { hang: true }), {
      sessionId: 'sess-command',
      timeoutMs: 40,
      firstEventTimeoutMs: 40,
      isPaused: () => false,
      onStall,
    });
    const events = await collect(silent);
    expect(onStall).toHaveBeenCalledTimes(1);
    expect(errorsIn(events)).toEqual([
      { type: 'error', data: expect.objectContaining({ message: expect.any(String) }) },
    ]);
    expect(events.at(-1)?.type).toBe('done');
  });
});
