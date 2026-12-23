import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '@dorkos/shared/types';
import { SLOT_WAIT_STATUS } from '@dorkos/shared/schemas';
import { coldTurnsRunning, withColdTurnSlot } from '../cold-turn-slots.js';

/** A turn that streams one event, then holds its program until `end()` is called. */
function heldTurn() {
  let end!: () => void;
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  async function* run(): AsyncGenerator<StreamEvent> {
    yield { type: 'text_delta', data: { text: 'hi' } } as StreamEvent;
    await ended;
    yield { type: 'done', data: {} } as StreamEvent;
  }
  return { run, end };
}

async function drain(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const event of stream) out.push(event);
  return out;
}

const isWait = (event: StreamEvent) =>
  event.type === 'system_status' && (event.data as { status?: string }).status === SLOT_WAIT_STATUS;

describe('cold turns wait on the warm ceiling (DOR-5754)', () => {
  it('holds a turn past the ceiling, says it is waiting, then runs it when a program frees', async () => {
    const limits = { ceiling: () => 2, warmLive: () => 1, beatMs: 5, waitMs: 5_000 };
    const first = heldTurn();
    const firstStream = withColdTurnSlot('first', first.run, limits);
    await firstStream.next();
    expect(coldTurnsRunning()).toBe(1);

    const second = heldTurn();
    const secondStream = withColdTurnSlot('second', second.run, limits);
    const waited = await secondStream.next();
    expect(isWait(waited.value as StreamEvent)).toBe(true);
    expect(coldTurnsRunning()).toBe(1);

    first.end();
    await drain(firstStream);
    const started = await secondStream.next();
    expect((started.value as StreamEvent).type).toBe('text_delta');
    expect(coldTurnsRunning()).toBe(1);
    second.end();
    await drain(secondStream);
    expect(coldTurnsRunning()).toBe(0);
  });

  it('says it is waiting before anything else, and gives up in plain words after the wait', async () => {
    const events = await drain(
      withColdTurnSlot('late', heldTurn().run, {
        ceiling: () => 3,
        warmLive: () => 3,
        beatMs: 5,
        waitMs: 30,
      })
    );
    expect(isWait(events[0]!)).toBe(true);
    expect(events.filter((event) => event.type === 'text_delta')).toEqual([]);
    expect(events.at(-2)).toMatchObject({
      type: 'error',
      data: { reason: 'warm-ceiling' },
    });
    expect(events.at(-1)?.type).toBe('done');
    expect(coldTurnsRunning()).toBe(0);
  });
});
