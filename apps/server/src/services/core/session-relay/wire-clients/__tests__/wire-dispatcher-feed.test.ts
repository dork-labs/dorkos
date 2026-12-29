/**
 * The dispatcher half on a computer whose home is remote (W20 S1, ruling 4):
 * only the home starts turns, a launch is this computer's only for a run the
 * home handed it, and stop marks are kept here.
 */
import { describe, expect, it } from 'vitest';
import { wireDispatcherFeed } from '../wire-dispatcher-feed.js';

const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';
const OTHER = '01KJXYKJYW4N8QGQ5W4GB6YR02';
const CHAT = '3f1c2b7a-8d4e-4f6a-9b0c-1d2e3f4a5b6c';

describe('the wire dispatcher feed', () => {
  it('refuses every turn this computer would start itself', () => {
    const feed = wireDispatcherFeed();
    expect(() => feed.accept({ chatKey: CHAT, origin: null })).toThrow(/home starts turns/u);
    expect(() => feed.runOfQueueRow({ chatKey: CHAT, queueMessageId: 'row-1' })).toThrow(
      /home starts turns/u
    );
    expect(feed.queueRowTaken(RUN, 'row-1')).toBe(false);
    // A run the home never handed it is gone, not started.
    expect(feed.launchBegins(RUN)).toEqual({ kind: 'gone' });
    expect(feed.liveRunOf(CHAT)).toBeUndefined();
  });

  it('launches a held run once per chat, and keeps its stop marks until it ends', () => {
    const held = new Set([RUN, OTHER]);
    const feed = wireDispatcherFeed({
      holds: (runId) => held.has(runId),
      chatOf: () => CHAT,
    });
    expect(feed.launchBegins(RUN)).toEqual({ kind: 'starting' });
    expect(feed.liveRunOf(CHAT)).toBe(RUN);
    expect(feed.launchBegins(OTHER)).toEqual({ kind: 'busy' });
    const mark = feed.stopMark(RUN);
    feed.askStop(RUN);
    expect(feed.stopAsked(RUN)).toBe(true);
    expect(feed.anyStopAsked(RUN, mark)).toBe(true);
    expect(feed.anyStopAsked(RUN, feed.stopMark(RUN))).toBe(false);
    feed.turnEnded(CHAT, { ending: 'completed' });
    expect(feed.liveRunOf(CHAT)).toBeUndefined();
    expect(feed.stopAsked(RUN)).toBe(false);
  });

  it('remembers a stop only for a run held here, and only so many', () => {
    const feed = wireDispatcherFeed({
      holds: (runId) => runId !== OTHER,
      chatOf: () => CHAT,
    });
    feed.askStop(OTHER);
    expect(feed.stopAsked(OTHER)).toBe(false);
    feed.askStop(RUN);
    for (let n = 0; n < 1_023; n++) feed.askStop(`run-${n}`);
    expect(feed.stopAsked(RUN)).toBe(true);
    feed.askStop('one-more');
    expect([feed.stopAsked(RUN), feed.stopAsked('one-more')]).toEqual([false, true]);
  });
});
