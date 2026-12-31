/**
 * A slash command that ran without the model loop: `/cost`, or a helper skill.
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

const errorsIn = (events: StreamEvent[]) => events.filter((event) => event.type === 'error');

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('a slash command that ran without the model loop', () => {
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
