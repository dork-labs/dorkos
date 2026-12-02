/**
 * One read's parts and places (spec `space-computer-contract` §6.2, step W8;
 * the API lead's rows): an answer is joined strictly in order and used whole
 * or not at all, and a computer's reads hold at most 8 places with 32 waiting.
 */
import { describe, expect, it, vi } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import {
  READ_ANSWER_MAX_BYTES,
  READ_PART_EVENT,
  READ_PART_MAX_CHARS,
  REMOTE_MAX_OPEN_READS,
  REMOTE_MAX_WAITING_READS,
  readParts,
} from '@dorkos/shared/wire/reads';
import { READ_DEADLINE_MS, ReadJoiner, readAnswer, type ReadChannel } from '../read-channel.js';
import { ReadSlots } from '../read-slots.js';
import { CHAT, COMPUTER_FOLDER, forwardingFixture } from './forwarding-fixture.js';

/** A part frame. */
const part = (index: number, last: boolean, data = '') => ({
  event: READ_PART_EVENT,
  data: { index, last, data },
});

/** The frames of one whole answer. */
const framesOf = (answer: unknown) =>
  readParts(answer)!.map((one) => ({ event: READ_PART_EVENT, data: one }));

describe('joining a read’s parts', () => {
  it('uses an answer only once its last part is in, parsed by the read’s allow list', () => {
    const joiner = new ReadJoiner('session.etag');
    for (const frame of framesOf({ etag: 'v1', extra: 'dropped' })) joiner.add(frame);
    expect(joiner.answer()).toEqual({ ok: true, answer: { etag: 'v1' } });
  });

  it.each([
    ['a gap', [part(1, true)]],
    ['a repeat', [part(0, false), part(0, true)]],
    ['a part out of order', [part(0, false), part(2, false)]],
    ['a part after the last', [part(0, true), part(1, true)]],
    ['a part over 512 KB', [part(0, true, 'A'.repeat(READ_PART_MAX_CHARS + 4))]],
    ['a frame that is not a part', [{ event: 'text_delta', data: {} }]],
  ])('ends the read as broken on %s', (_why, frames) => {
    const joiner = new ReadJoiner('session.etag');
    const steps = frames.map((frame) => joiner.add(frame));
    expect(steps.at(-1)).toMatchObject({ code: 'read_broken', feature: 'session.etag' });
    expect(joiner.answer()).toMatchObject({ ok: false });
  });

  it('ends the read at once past 16 MB, naming it, and keeps nothing', () => {
    const joiner = new ReadJoiner('session.history');
    const chunk = (READ_PART_MAX_CHARS * 3) / 4;
    let step: unknown = 'more';
    for (let index = 0, left = READ_ANSWER_MAX_BYTES + 1; left > 0; index += 1) {
      const bytes = Math.min(chunk, left);
      left -= bytes;
      step = joiner.add(part(index, false, Buffer.alloc(bytes, 'a').toString('base64url')));
    }
    expect(step).toMatchObject({ code: 'read_too_large', feature: 'session.history' });
    expect(joiner.answer()).toMatchObject({ ok: false });
  });

  it('refuses a whole answer that is not the read’s shape', () => {
    const joiner = new ReadJoiner('session.etag');
    for (const frame of framesOf({ etag: 42 })) joiner.add(frame);
    expect(joiner.answer()).toMatchObject({ ok: false, error: { code: 'read_bad_answer' } });
  });
});

describe('a read’s deadline (round 2, N3)', () => {
  it('ends a read whose parts trickle in, after five minutes in all', async () => {
    vi.useFakeTimers();
    try {
      let send: (frame: { event: string; data: unknown }) => void = () => undefined;
      const channel: ReadChannel = {
        agreed: () => ['session.etag'],
        open: (_ask, onFrame) => {
          send = onFrame;
          return () => undefined;
        },
      };
      const read = readAnswer(channel, new ReadSlots(), {
        op: 'session.etag',
        runtime: 'test',
        sessionId: CHAT,
      });
      const outcome = read.then(
        () => 'answered',
        (error: { wire?: { code: string } }) => error.wire?.code
      );
      for (let n = 0; n * 20_000 <= READ_DEADLINE_MS; n += 1) {
        await vi.advanceTimersByTimeAsync(20_000);
        send(part(n, false, 'AA'));
      }
      expect(await outcome).toBe('read_broken');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a computer’s read places', () => {
  it('lets the 9th read wait for a place, and refuses one past 32 waiting', async () => {
    const slots = new ReadSlots();
    const held = await Promise.all(
      Array.from({ length: REMOTE_MAX_OPEN_READS }, () => slots.take())
    );
    let granted = false;
    const ninth = slots.take().then((release) => {
      granted = true;
      return release;
    });
    for (let i = 1; i < REMOTE_MAX_WAITING_READS; i += 1) void slots.take().catch(() => undefined);
    await expect(slots.take()).rejects.toMatchObject({ wire: { code: 'reads_busy' } });
    expect(granted).toBe(false);

    held[0]!();
    (await ninth)();
    expect(granted).toBe(true);
  });

  it('frees every place and fails every waiting read when the computer drops', async () => {
    const runtime = new FakeAgentRuntime('test');
    runtime.getSessionETag.mockReturnValue(new Promise(() => undefined));
    const { forwarding, channel, slots } = forwardingFixture(runtime);
    const reads = Array.from({ length: REMOTE_MAX_OPEN_READS + 2 }, () =>
      forwarding.getSessionETag(COMPUTER_FOLDER, CHAT)
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect([slots.openCount, slots.waitingCount]).toEqual([REMOTE_MAX_OPEN_READS, 2]);

    channel().drop();

    for (const read of reads)
      await expect(read).rejects.toMatchObject({ code: 'REMOTE_READ_FAILED' });
    expect([slots.openCount, slots.waitingCount]).toEqual([0, 0]);
  });
});
