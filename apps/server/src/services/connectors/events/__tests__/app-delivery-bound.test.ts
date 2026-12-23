/**
 * A mini app that is slow with a routed event never holds up the rest of the
 * delivery worker's pass (§10.3): agents' rows go first, each app delivery is
 * bounded, and the pass stops waiting the moment it aborts. A routed event the
 * app didn't finish stays for a retry. Real SQLite.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP, fixture, owner, signal } from './app-routes.fixture.js';

/** A handler that never answers. */
const never = () => new Promise<void>(() => undefined);

afterEach(() => vi.useRealTimers());

describe('a slow mini app holds up nothing else', () => {
  it('hands an agent its row before a mini app that never answers, then gives up on the app at the bound', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const f = await fixture(false);
    const routed = await f.grants.approve(
      owner,
      { reviewId: 'routed-review', scopes: [f.scope], extensionId: APP },
      signal()
    );
    const handler = vi.fn(never);
    f.apps.register(APP, handler);
    const routedId = f.enqueue('event-for-app', routed.selections[0]!);
    f.enqueue('event-for-agent');
    let done = false;
    const pass = f.worker.recover(signal()).finally(() => (done = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(f.prepareTarget).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledOnce();
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(pass).resolves.toBe(2);
    expect(f.state(routedId)).toMatchObject({
      state: 'received',
      failureCode: 'event_destination_unavailable',
    });
  });

  it('stops the page at once when the pass aborts, and leaves the app’s rows for a retry', async () => {
    const f = await fixture();
    const handler = vi.fn(never);
    f.apps.register(APP, handler);
    const first = f.enqueue('event-one');
    const second = f.enqueue('event-two');
    const stop = new AbortController();
    const pass = f.worker.recover(stop.signal);
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
    stop.abort();
    await expect(pass).resolves.toBe(1);
    expect(handler).toHaveBeenCalledOnce();
    const [started, waiting] = [first, second].map((id) => f.state(id));
    const touched = started!.attemptCount > 0 ? started! : waiting!;
    const untouched = touched === started ? waiting! : started!;
    expect(touched).toMatchObject({
      state: 'received',
      failureCode: 'event_destination_unavailable',
    });
    expect(untouched).toMatchObject({ state: 'received', attemptCount: 0 });
  });
});
