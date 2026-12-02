/**
 * Re-seat lines when each turn's frame finishes before its run is recorded
 * ended, as in production (T10b-2): the frame's decision stands, and the
 * outbox adds no second line after it.
 */
import { describe, expect, it, vi } from 'vitest';
import { open, SOON } from './reseat-in-room.fixtures.js';

// No pause or damped-line row here, on purpose: (1) a frame's paused line is written under the
// chain's key, so the outbox's later write under it is a no-op without any fix; (2) a damped
// paused frame line cannot arise, since a member runs one turn per room and the pause refuses
// the next at admission; (3) a damped line of any other kind is one nobody named the agent in,
// and the outbox then writes no `agent_declined` either, so such a row cannot fail.
describe('when each frame finishes before its run is recorded ended (production’s order)', () => {
  /** Post, let every frame finish, then record the runs ended and run the outbox. */
  async function postInOrder(w: ReturnType<typeof open>): Promise<void> {
    w.harness.computer!.deferEnds = 'later';
    w.harness.service.post(w.room.id, w.harness.viewer, {
      authorId: w.harness.human,
      text: '@ana go',
    });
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

  it('keeps the out-of-usage line alone when saving the frame’s decision fails', async () => {
    const w = open({
      accounts: [
        { id: 'claude4', limitedUntil: SOON() },
        { id: 'claude3', limitedUntil: SOON(), knownOut: true },
      ],
      bound: true,
      turn: () => 'fail',
    });
    const answers = w.harness.store.turnAnswers;
    const stamp = answers.stamp.bind(answers);
    // The frame's own write of its decision fails; a line's write of it does not.
    vi.spyOn(answers, 'stamp').mockImplementation((row, tx) => {
      if (row.how === 'settled' && tx === undefined) throw new Error('database is locked');
      stamp(row, tx);
    });
    await postInOrder(w);
    expect(w.notices().map((n) => n.notice)).toEqual(['turn_failed']);
    // And the frame still let its claim go: Ana is not left working in the room.
    const triggers = (
      w.harness.service as unknown as { triggers: { claimed: Map<string, unknown> } }
    ).triggers;
    expect(triggers.claimed.size).toBe(0);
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
