/**
 * A turn whose setup is slow (OpenCode's first `session.create` on a fresh computer) can be
 * stopped before it sends, says it is getting ready, and gives up past its cap — never sending a
 * prompt into a turn nobody reads, whose tool ask would then wait forever.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StreamEvent } from '@dorkos/shared/types';
import { TURN_NOT_STARTED_CODE } from '@dorkos/shared/constants';
import { withStallGuard } from '../../../../session/stall-guard.js';
import {
  SETUP_CAP_MS,
  SETUP_NOTICE_DELAY_MS,
  SETUP_NOTICE_INTERVAL_MS,
  SETUP_SLOW_MESSAGE,
  SETUP_TIMED_OUT_MESSAGE,
} from '../../tool-turn/turn-setup.js';
import { sessionInfo } from '../opencode-sse-fixtures.js';
import { toolTurnFixture } from './fixture.js';

type Fixture = Awaited<ReturnType<typeof toolTurnFixture>>;
const fixtures: Fixture[] = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const f of fixtures.splice(0)) await f.close();
  vi.restoreAllMocks();
});

/** A fixture whose next `session.create` waits until the test lets it answer. */
async function heldCreate() {
  const f = await toolTurnFixture();
  fixtures.push(f);
  let answer!: () => void;
  let created!: () => void;
  const answered: Array<() => void> = [];
  const called = new Promise<void>((resolve) => (created = resolve));
  // The sidecar's store holds the slow session too, so `get` and `update` find it.
  const store = sessionInfo('ses_slow', f.desk);
  f.sidecar.client.session.create.mockImplementationOnce(async () => {
    created();
    await new Promise<void>((resolve) => (answer = resolve));
    for (const hook of answered) hook();
    return { data: store };
  });
  f.sidecar.client.session.get.mockImplementation(async () => ({ data: store }));
  f.sidecar.client.session.update.mockImplementation(async () => ({ data: store }));
  return {
    f,
    called,
    answer: () => answer(),
    onAnswered: (hook: () => void) => answered.push(hook),
  };
}

/** Read a stream to its end in the background. */
function drain(stream: AsyncIterable<StreamEvent>) {
  const events: StreamEvent[] = [];
  const finished = (async () => {
    for await (const event of stream) events.push(event);
  })();
  return { events, finished };
}

/** Let a released setup run on as far as it would. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}

const statuses = (events: StreamEvent[]) => events.filter((e) => e.type === 'system_status');

describe('OpenCode turn setup', () => {
  it('a Stop that lands as setup finishes, before the turn starts, ends it quietly unsent', async () => {
    const { f, called, answer, onAnswered } = await heldCreate();
    const run = drain(f.makeStream());
    await called;
    // The first timer cleared once the session exists is the setup wait's own tick, cleared
    // after setup has won its race and before the turn starts: the Stop lands exactly there.
    const realClear = globalThis.clearTimeout;
    let stop: Promise<unknown> | undefined;
    onAnswered(() => {
      vi.spyOn(globalThis, 'clearTimeout').mockImplementation((timer) => {
        stop ??= f.runtime.interruptQuery('s1');
        realClear(timer);
      });
    });

    answer();
    await run.finished;
    await expect(stop).resolves.toMatchObject({ outcome: 'closed' });
    expect(run.events).toEqual([{ type: 'done', data: { sessionId: 's1' } }]);
    expect(f.runtime.isTurnOpen('s1')).toBe(false);
    await settle();
    expect(f.sidecar.client.session.promptAsync).not.toHaveBeenCalled();
  });

  it('a Stop while the session is being created closes the turn, and the prompt is never sent', async () => {
    const { f, called, answer } = await heldCreate();
    const run = drain(f.makeStream());
    await called;

    await expect(f.runtime.interruptQuery('s1')).resolves.toMatchObject({ outcome: 'closed' });
    await run.finished;
    expect(run.events.at(-1)).toMatchObject({ type: 'done' });
    expect(f.runtime.isTurnOpen('s1')).toBe(false);

    answer();
    await settle();
    expect(f.sidecar.client.session.promptAsync).not.toHaveBeenCalled();
  });

  it('the stall guard stopping a turn still setting up stops it, and the prompt is never sent', async () => {
    const { f, called, answer } = await heldCreate();
    const guarded = withStallGuard(f.makeStream(), {
      sessionId: 's1',
      timeoutMs: 60_000,
      firstEventTimeoutMs: 50,
      isPaused: () => false,
      onStall: () => f.runtime.interruptQuery('s1'),
    });
    const run = drain(guarded);
    await called;
    await run.finished;

    expect(run.events[0]).toMatchObject({ type: 'error', data: { code: 'turn_stalled' } });
    expect(run.events[0]?.data).toMatchObject({ details: 'The in-flight turn was aborted.' });
    await vi.waitFor(() => expect(f.runtime.isTurnOpen('s1')).toBe(false));

    answer();
    await settle();
    expect(f.sidecar.client.session.promptAsync).not.toHaveBeenCalled();
  });

  it('says OpenCode is getting ready while setup is slow, then runs the turn', async () => {
    const { f, called, answer } = await heldCreate();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const run = drain(f.makeStream());
    await called;

    await vi.advanceTimersByTimeAsync(SETUP_NOTICE_DELAY_MS - 1_000);
    expect(statuses(run.events)).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(statuses(run.events)).toEqual([
      { type: 'system_status', data: { message: SETUP_SLOW_MESSAGE } },
    ]);
    await vi.advanceTimersByTimeAsync(SETUP_NOTICE_INTERVAL_MS);
    expect(statuses(run.events)).toHaveLength(2);

    answer();
    await vi.waitFor(() => expect(f.sidecar.client.session.promptAsync).toHaveBeenCalledTimes(1));
    await f.finish();
    await run.finished;
    expect(run.events.at(-1)).toMatchObject({ type: 'done' });
    expect(run.events.some((e) => e.type === 'error')).toBe(false);
  });

  it('ends the turn unsent, with a clear error, when setup runs past its cap', async () => {
    const { f, called, answer } = await heldCreate();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const run = drain(f.makeStream());
    await called;

    await vi.advanceTimersByTimeAsync(SETUP_CAP_MS);
    await run.finished;
    expect(run.events.slice(-2)).toEqual([
      {
        type: 'error',
        data: {
          message: SETUP_TIMED_OUT_MESSAGE,
          code: TURN_NOT_STARTED_CODE,
          reason: 'runtime-not-ready',
          category: 'execution_error',
        },
      },
      { type: 'done', data: { sessionId: 's1' } },
    ]);
    expect(f.runtime.isTurnOpen('s1')).toBe(false);

    vi.useRealTimers();
    answer();
    await settle();
    expect(f.sidecar.client.session.promptAsync).not.toHaveBeenCalled();
  });
});
