import { describe, expect, it, vi } from 'vitest';
import type { DispatchHoldHandshake } from '@dorkos/shared/agent-runtime';
import type { QueuedWaitingOn, StreamEvent } from '@dorkos/shared/types';
import { awaitDispatchDecision } from '../dispatch-decision.js';

const waitingOn: QueuedWaitingOn = {
  reason: 'background-work',
  holding: { agents: 1, shells: 0, other: 0 },
  pins: ['cwd'],
  since: 1,
  releaseAt: 2,
};
const done = { type: 'done', data: {} } as StreamEvent;

/** A runtime closing the process its turn was replacing. */
const closing = () => new Promise((resolve) => setTimeout(resolve, 20));

/** Drain a stream into an array. */
async function drain(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const event of stream) out.push(event);
  return out;
}

describe('awaitDispatchDecision (DOR-2065)', () => {
  it.each(['silent', 'proceed', 'event', 'throw'])(
    'does not rearm an attempted send after an ambiguous %s',
    async (result) => {
      const release = vi.fn();
      await awaitDispatchDecision(
        async function* (hold) {
          if (result === 'silent') return;
          hold.hold(waitingOn);
          if (result === 'proceed') hold.proceed();
          if (result === 'event') yield done;
          if (result === 'throw') throw new Error('Interrupted stream');
        },
        undefined,
        release
      );
      expect(release).not.toHaveBeenCalled();
    }
  );

  it('reports a hold the runtime made before yielding', async () => {
    let accepted: boolean | undefined;
    const decision = await awaitDispatchDecision(async function* (hold: DispatchHoldHandshake) {
      accepted = hold.hold(waitingOn);
    });
    expect(decision).toEqual({ held: waitingOn });
    expect(accepted).toBe(true);
  });

  it('refuses a hold that comes after it stopped waiting, so the runtime goes on', async () => {
    let accepted: boolean | undefined;
    const decision = await awaitDispatchDecision(async function* (hold: DispatchHoldHandshake) {
      await new Promise((resolve) => setTimeout(resolve, 30));
      accepted = hold.hold(waitingOn);
      if (!accepted) yield done;
    }, 5);

    expect('stream' in decision).toBe(true);
    const events = await drain((decision as { stream: AsyncIterable<StreamEvent> }).stream);
    expect(accepted).toBe(false);
    expect(events).toEqual([done]);
  });

  it('replays the first event and continues the same stream after proceed', async () => {
    const decision = await awaitDispatchDecision(async function* (hold: DispatchHoldHandshake) {
      hold.proceed();
      yield { type: 'text_delta', data: { text: 'a' } } as StreamEvent;
      yield done;
    });
    const events = await drain((decision as { stream: AsyncIterable<StreamEvent> }).stream);
    expect(events.map((event) => event.type)).toEqual(['text_delta', 'done']);
  });

  it('keeps a runtime that proceeded waiting until the caller reads the stream (W20, D20)', async () => {
    let sent = false;
    const decision = await awaitDispatchDecision(async function* (hold: DispatchHoldHandshake) {
      await hold.proceed();
      sent = true;
      yield done;
    });
    // The caller records the turn's start here: no words may have gone out yet.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sent).toBe(false);
    await drain((decision as { stream: AsyncIterable<StreamEvent> }).stream);
    expect(sent).toBe(true);
  });

  it('sends no words when a stop lands while the runtime waits to send', async () => {
    let sent = false;
    let stopped = false;
    const ended = vi.fn();
    const decision = await awaitDispatchDecision(
      async function* (hold: DispatchHoldHandshake) {
        try {
          const go = hold.proceed();
          stopped = true;
          await go;
          sent = true;
          yield done;
        } finally {
          await closing();
          ended();
        }
      },
      undefined,
      undefined,
      () => stopped
    );
    expect(decision).toEqual({ stopped: true });
    // Answered only once the runtime is done, so the next turn never meets what it was closing.
    expect(ended).toHaveBeenCalledOnce();
    expect(sent).toBe(false);
  });

  it('ends a runtime waiting to send when its turn is dropped unread', async () => {
    let sent = false;
    const ended = vi.fn();
    const decision = await awaitDispatchDecision(async function* (hold: DispatchHoldHandshake) {
      try {
        await hold.proceed();
        sent = true;
        yield done;
      } finally {
        await closing();
        ended();
      }
    });
    const { stream } = decision as { stream: AsyncIterable<StreamEvent> };
    await stream[Symbol.asyncIterator]().return!();
    expect(ended).toHaveBeenCalledOnce();
    expect(sent).toBe(false);
    expect(await drain(stream)).toEqual([]);
  });
});
