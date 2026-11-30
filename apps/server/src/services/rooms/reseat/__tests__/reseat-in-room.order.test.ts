/**
 * Re-seat lines when each turn's frame finishes before its run is recorded
 * ended, as in production (T10b-2): the frame's decision stands, and the
 * outbox adds no second line after it.
 */
import { describe, expect, it } from 'vitest';
import { open, SOON } from './reseat-in-room.fixtures.js';

describe('when each frame finishes before its run is recorded ended (production’s order)', () => {
  /** Post, let every frame finish, then record the runs ended and run the outbox. */
  async function postInOrder(w: ReturnType<typeof open>): Promise<void> {
    w.harness.computer!.deferEnds = 'later';
    w.harness.service.post(w.room.id, { authorId: w.harness.human, text: '@ana go' });
    await w.harness.service.triggersIdle();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await w.harness.record.worker.runOnce();
    await w.harness.service.triggersIdle();
  }

  it('keeps the out-of-usage line alone: no turn_failed after it', async () => {
    const w = open({
      accounts: [
        { id: 'claude4', limitedUntil: SOON() },
        { id: 'claude3', limitedUntil: SOON(), knownOut: true },
      ],
      bound: true,
      turn: () => 'fail',
    });
    await postInOrder(w);
    expect(w.notices().map((n) => n.notice)).toEqual(['turn_failed']);
    expect(w.notices()[0]!.text).toMatch(/out of usage/);
  });

  it('keeps a re-run that continues an answer from being called a decline', async () => {
    const w = open({
      accounts: [{ id: 'claude4', limitedUntil: SOON() }, { id: 'claude3' }],
      bound: true,
      turn: (request) => (request.sessionId === 'old-seat' ? 'post-then-fail' : 'quiet'),
    });
    await postInOrder(w);
    expect(w.notices().map((n) => n.notice)).toEqual(['agent_reseated']);
  });
});
