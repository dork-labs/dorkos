import { afterEach, describe, expect, it } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { attachTurnRules, setTurnRulesAttach, type TurnRulesAttach } from '../attach-turn-rules.js';

type TurnRulesRequest = Parameters<TurnRulesAttach>[0];

/** A runtime whose turn yields one event, or throws after it when `fail` is set. */
function fakeRuntime(fail = false): AgentRuntime {
  return {
    async *sendMessage(): AsyncGenerator<StreamEvent> {
      yield { type: 'done', data: {} } as unknown as StreamEvent;
      if (fail) throw new Error('turn failed');
    },
  } as unknown as AgentRuntime;
}

afterEach(() => setTurnRulesAttach(null));

describe("a send lets go of its rules object when the run's stream ends", () => {
  const record = () => {
    const held: TurnRulesRequest[] = [];
    const released: (string | undefined)[] = [];
    setTurnRulesAttach((request) => {
      held.push(request);
      return () => released.push(request.runId);
    });
    return { held, released };
  };

  it('on a finished, a failed and an abandoned stream', async () => {
    const { held, released } = record();
    for await (const _ of attachTurnRules(fakeRuntime()).sendMessage('chat-a', 'hi', {
      runId: 'run-1',
    }))
      void _;
    await expect(async () => {
      for await (const _ of attachTurnRules(fakeRuntime(true)).sendMessage('chat-a', 'hi', {
        runId: 'run-2',
      }))
        void _;
    }).rejects.toThrow('turn failed');
    const abandoned = attachTurnRules(fakeRuntime()).sendMessage('chat-a', 'hi', {
      runId: 'run-3',
    });
    await abandoned.next();
    await abandoned.return(undefined);
    expect(released).toEqual(held.map((request) => request.runId));
    expect(released).toEqual(['run-1', 'run-2', 'run-3']);
  });

  it('before the stream ends, the object is still held', async () => {
    const { released } = record();
    const events = attachTurnRules(fakeRuntime()).sendMessage('chat-a', 'hi');
    await events.next();
    expect(released).toEqual([]);
  });

  it('a send with no run record carries no run id, never a stand-in', async () => {
    const { held } = record();
    for await (const _ of attachTurnRules(fakeRuntime()).sendMessage('chat-a', 'hi')) void _;
    expect(held).toHaveLength(1);
    expect(held[0]).not.toHaveProperty('runId');
  });
});
