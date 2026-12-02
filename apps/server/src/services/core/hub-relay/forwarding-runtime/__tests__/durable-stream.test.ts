/**
 * A chat on another computer, watched through the home's real durable stream
 * (spec `space-computer-contract` §6.2 and §15.2, proofs O17 and D9): a window
 * that dropped resumes from its last cursor with no event lost or shown twice,
 * a cursor from before the computer restarted gets one fresh snapshot, and a
 * window's first resume before any frame gets one too.
 *
 * The computer's runtime reads the real projector registry, as Claude Code's
 * adapter does; its real read server answers through an in-memory channel;
 * the home's real forwarding runtime and `deliverSessionStream` do the rest.
 * Only the window is a stand-in.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentRuntime, SessionOpts } from '@dorkos/shared/agent-runtime';
import type { StreamFrame } from '@dorkos/shared/stream-socket';
import {
  disposeProjector,
  getOrCreateProjector,
  peekProjector,
  streamGenerationOf,
  type RawSessionEvent,
} from '../../../../session/session-state-projector.js';
import { STREAM_EPOCH, parseResumeCursor } from '../../../../../lib/stream-cursor.js';
import { logger } from '../../../../../lib/logger.js';
import type { DurableStreamSink } from '../../../streams/durable-stream-sink.js';
import { deliverSessionStream } from '../../../streams/screen/session-stream-delivery.js';
import { __resetSessionStreamWatchForTests } from '../../../streams/session-stream-watch.js';
import { CHAT, forwardingFixture } from './forwarding-fixture.js';

const CTX = { cwd: '/srv/agent/projects/site', permissionMode: 'default' } as SessionOpts;

/** The computer's runtime: the projector registry, as Claude Code's adapter reads it. */
const computerRuntime = {
  type: 'test',
  getInternalSessionId: () => undefined,
  streamGeneration: (_ctx: SessionOpts, id: string) => streamGenerationOf(peekProjector(id)),
  getSessionSnapshot: (_ctx: SessionOpts, id: string) =>
    getOrCreateProjector(id).buildSnapshot(async () => []),
  subscribeSession: (_ctx: SessionOpts, id: string, since?: number, signal?: AbortSignal) =>
    getOrCreateProjector(id).subscribe(since, signal),
} as unknown as AgentRuntime;

/** One window on the home: keeps every frame, and the cursor it would reconnect with. */
class WindowSink implements DurableStreamSink {
  readonly frames: StreamFrame[] = [];
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private left = false;

  get closed(): boolean {
    return this.left;
  }

  async send(frame: StreamFrame): Promise<void> {
    this.frames.push(frame);
  }

  end(): void {}

  leave(): void {
    this.left = true;
    this.controller.abort();
  }

  texts(): string[] {
    return this.frames
      .filter((frame) => frame.event === 'text_delta')
      .map((frame) => (frame.data as { text: string }).text);
  }

  lastId(): string | undefined {
    return [...this.frames].reverse().find((frame) => frame.id !== undefined)?.id;
  }
}

/** One whole turn on the computer. */
function turn(text: string): void {
  const projector = getOrCreateProjector(CHAT, CTX.cwd);
  projector.ingest({ type: 'turn_start' });
  projector.ingest({ type: 'text_delta', text } as RawSessionEvent);
  projector.ingest({ type: 'turn_end' });
}

describe('a chat on another computer, through the home’s durable stream', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    disposeProjector(CHAT);
    __resetSessionStreamWatchForTests();
  });

  /** Open a window over the home's forwarding runtime; resolves when its stream ends. */
  function open(runtime: AgentRuntime, sink: WindowSink, lastEventId?: string): Promise<void> {
    return deliverSessionStream(sink, {
      sessionId: CHAT,
      runtime,
      ctx: CTX,
      resume: parseResumeCursor(lastEventId, undefined, { resourceId: CHAT }),
      principal: { kind: 'operator' },
    });
  }

  it('resumes a dropped window from its last cursor, nothing lost or shown twice (D9)', async () => {
    const { forwarding, channel, reconnect } = forwardingFixture(computerRuntime);
    const first = new WindowSink();
    const firstDone = open(forwarding, first);
    await vi.waitFor(() => expect(first.frames[0]?.event).toBe('snapshot'));
    turn('one');
    await vi.waitFor(() => expect(first.texts()).toEqual(['one']));

    channel().drop();
    await firstDone;
    turn('two');
    reconnect();

    const second = new WindowSink();
    const secondDone = open(forwarding, second, first.lastId());
    turn('three');
    await vi.waitFor(() => expect(second.texts()).toEqual(['two', 'three']));
    expect(second.frames.some((frame) => frame.event === 'snapshot')).toBe(false);
    second.leave();
    await secondDone;
  });

  it('gives one fresh snapshot to a cursor from before the computer restarted (O17)', async () => {
    const { forwarding, state } = forwardingFixture(computerRuntime);
    const first = new WindowSink();
    const firstDone = open(forwarding, first);
    await vi.waitFor(() => expect(first.frames[0]?.event).toBe('snapshot'));
    turn('one');
    await vi.waitFor(() => expect(first.texts()).toEqual(['one']));
    first.leave();
    await firstDone;

    state.bootId = '01KJXYKJYW4N8QGQ5W4GB6YB01';
    const second = new WindowSink();
    const secondDone = open(forwarding, second, first.lastId());
    await vi.waitFor(() => expect(second.frames[0]?.event).toBe('snapshot'));
    expect(second.frames.filter((frame) => frame.event === 'snapshot')).toHaveLength(1);
    second.leave();
    await secondDone;
  });

  it('gives one fresh snapshot when the computer restarted and its report has not come yet (S1)', async () => {
    const { forwarding } = forwardingFixture(computerRuntime);
    const first = new WindowSink();
    const firstDone = open(forwarding, first);
    await vi.waitFor(() => expect(first.frames[0]?.event).toBe('snapshot'));
    turn('one');
    await vi.waitFor(() => expect(first.texts()).toEqual(['one']));
    first.leave();
    await firstDone;

    // The computer's counter is replaced; the home still names the old boot.
    disposeProjector(CHAT);
    turn('two');
    const warned = vi.spyOn(logger, 'warn');
    const second = new WindowSink();
    await open(forwarding, second, first.lastId());
    // It ends as a retired feed, never as an error, so the window simply reconnects.
    expect(second.frames).toEqual([]);
    expect(warned).not.toHaveBeenCalledWith('[session stream] error', expect.anything());

    const third = new WindowSink();
    const thirdDone = open(forwarding, third, first.lastId());
    await vi.waitFor(() => expect(third.frames[0]?.event).toBe('snapshot'));
    expect(third.frames.filter((frame) => frame.event === 'snapshot')).toHaveLength(1);
    third.leave();
    await thirdDone;
  });

  it('answers g0 before it has seen the chat, so a first resume gets one snapshot (O17)', async () => {
    const { forwarding } = forwardingFixture(computerRuntime);
    expect(forwarding.streamGeneration(CTX, CHAT)).toBe('g0');
    const window = new WindowSink();
    const done = open(forwarding, window, `${CHAT}-${STREAM_EPOCH}-g0-3`);
    await vi.waitFor(() => expect(window.frames[0]?.event).toBe('snapshot'));
    expect(window.frames.filter((frame) => frame.event === 'snapshot')).toHaveLength(1);
    window.leave();
    await done;
  });
});
