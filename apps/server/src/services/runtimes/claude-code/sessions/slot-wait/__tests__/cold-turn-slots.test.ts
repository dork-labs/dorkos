import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '@dorkos/shared/types';
import { SLOT_WAIT_STATUS } from '@dorkos/shared/schemas';
import type { AgentSession } from '../../../agent-types.js';
import type { MessageSenderOpts } from '../../../messaging/message-sender-shared.js';
import { SessionPumpRegistry } from '../../session-pump-registry.js';
import { coldTurnsRunning } from '../slot-line.js';
import { coldSdkTurn } from '../cold-turn-slots.js';

/** One pool for every cold turn here: they share its line. */
const pool = new SessionPumpRegistry((id) => id);

/** A cold turn whose program is `run`, with `ceiling - warm` programs left for cold turns. */
function coldTurn(
  id: string,
  run: () => AsyncIterable<StreamEvent>,
  limits: { ceiling: number; warm: number; waitMs: number }
) {
  return coldSdkTurn(pool, id, 'hello', {} as AgentSession, {} as MessageSenderOpts, undefined, {
    run,
    ceiling: () => limits.ceiling - limits.warm,
    waitMs: limits.waitMs,
    beatMs: 5,
  });
}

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
    const limits = { ceiling: 2, warm: 1, waitMs: 5_000 };
    const first = heldTurn();
    const firstStream = coldTurn('first', first.run, limits);
    await firstStream.next();
    expect(coldTurnsRunning()).toBe(1);

    const second = heldTurn();
    const secondStream = coldTurn('second', second.run, limits);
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
      coldTurn('late', heldTurn().run, { ceiling: 3, warm: 3, waitMs: 30 })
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
