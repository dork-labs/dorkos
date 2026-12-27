/**
 * The run stream (spec `send-to-an-agent` §9.2, D9): a narrow view of one run
 * for a caller that may read it (`readableRun`, §9.5). It carries the run's
 * status changes, the words of the agent's reply as they are written, that an
 * action waits for a person, and how the run ended with its reply. Never a tool
 * call, a tool result, thinking, a held action's content, or any other chat's
 * or run's events: that is why it is not the chat's own stream.
 *
 * Every frame is a `DorkOsEvent` envelope, numbered by one
 * {@link EventReplayBuffer} per run, so a reader that reconnects with
 * `Last-Event-ID` inside the window is sent the gap. Any other reconnect gets a
 * snapshot: one `run.status` with the run as it is now, then, once the reply
 * has begun, one `run.text` with `snapshot: true` holding it so far; snapshot
 * frames sit outside the numbering (`seq: null`, no id). A stream opened after
 * the run ended sends `run.status` and `run.ended` and closes. A run a pause put
 * back in line starts its reply over, so its stream does too. A run another run
 * took over (`superseded`) ends with no reply, as `runs.get` answers it.
 *
 * A run's channel is opened by its first reader and closed when the run ends;
 * it hears the space face's `watch` for status and `watchEvents` for the turn.
 * Nothing here limits how long a run or a reader lasts.
 *
 * `run.ended` carries the reply as `runs.get` reads it, so each reader gets its
 * own copy; it is numbered once and never replayed.
 *
 * **An agent never gets `run.text`**, live, replayed or in a snapshot. The words
 * are another agent's, so it reads them the way `runs.get` hands them over: once,
 * in `run.ended`, inside the fence, its turn marked by what the run's chat held
 * by then (`replyFor`). A person and a program get the words as they are written.
 *
 * @module services/runs/sends/run-stream
 */
import type { DorkOsEventType } from '@dorkos/shared/dorkos-events';
import type { RunStreamEvent } from '@dorkos/shared/agent-send-schemas';
import type { StreamEvent } from '@dorkos/shared/types';
import { logger } from '../../../lib/logger.js';
import { EventReplayBuffer } from '../../../lib/event-stream/event-replay-buffer.js';
import { parseResumeCursor } from '../../../lib/stream-cursor.js';
import type { CallerIdentity } from '../../core/capabilities/context/caller.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/index.js';
import { RUN_ENDS } from '../run-turn-stream.js';
import type { TurnRun } from '../run-types.js';
import { callerKeyOf, type DirectSendDeps } from './send-deps.js';
import { replyFor, runStreamDeps } from './run-doors.js';

/** How many run streams one caller may hold open, and all callers together. */
const STREAMS_PER_CALLER = 64;
const STREAMS_IN_ALL = 500;

/** The turn events that say an action waits for a person (§7.7). */
const HELD_EVENTS: ReadonlySet<StreamEvent['type']> = new Set([
  'approval_required',
  'question_prompt',
  'elicitation_prompt',
  'capability_approval_required',
]);

/** One reader of a run's stream: where its frames go, and who it is. */
export interface RunStreamReader {
  /** Write one encoded SSE frame. */
  write(frame: string): void;
  /** End the stream: the run ended. */
  close(): void;
  /**
   * Who is reading, for what it may hear and the reply `run.ended` carries. The
   * caller is required, so no door can open a stream without saying who reads.
   */
  readonly context: CapabilityHandlerContext & { readonly caller: CallerIdentity };
}

/**
 * The kinds of caller that get the words as they are written. An agent is not
 * one (see the module doc), and a kind added later is not until it is named here.
 */
const HEARS_TEXT: ReadonlySet<CallerIdentity['kind']> = new Set(['person', 'program', 'peer']);

/** Whether this reader gets this type of frame, decided here for every door. */
function mayHear(reader: RunStreamReader, type: DorkOsEventType): boolean {
  return type !== 'run.text' || HEARS_TEXT.has(reader.context.caller.kind);
}

type Payload<T extends RunStreamEvent['type']> = Extract<RunStreamEvent, { type: T }>['payload'];

/**
 * One SSE frame: `id:` only on a numbered frame, `event:` repeating the type,
 * `data:` the whole envelope.
 */
function encodeFrame(
  type: RunStreamEvent['type'],
  payload: unknown,
  numbered?: { seq: number; frameId: string }
): string {
  const envelope = { seq: numbered?.seq ?? null, at: new Date().toISOString(), type, payload };
  const id = numbered ? `id: ${numbered.frameId}\n` : '';
  return `${id}event: ${type}\ndata: ${JSON.stringify(envelope)}\n\n`;
}

/** A run's status as `run.status` carries it. */
function statusOf(run: TurnRun): Payload<'run.status'> {
  return {
    status: run.status,
    ...(run.status === 'queued' && run.waitReason !== null ? { waiting: run.waitReason } : {}),
  };
}

/** One live run's numbering, readers and the reply written so far. */
class RunChannel {
  buffer: EventReplayBuffer<string>;
  readonly readers = new Set<RunStreamReader>();
  /** The reply so far, for a snapshot: what was written before this channel opened, then what it heard. */
  text = '';
  private lastStatus: string;
  private readonly stops: (() => void)[] = [];

  constructor(
    private readonly hub: RunStreamHub,
    readonly run: TurnRun
  ) {
    this.buffer = new EventReplayBuffer<string>(run.id);
    this.lastStatus = JSON.stringify(statusOf(run));
    const port = hub.deps.port();
    if (!port) return;
    this.stops.push(
      port.watch((moved) => this.moved(moved), { runId: run.id }),
      port.watchEvents(run.id, (event) => this.heard(event))
    );
    // The first reader may join mid-reply. Only a turn under way has words of its own.
    if (run.status === 'started' || run.status === 'running') {
      this.text = hub.deps.replySoFar(run);
    }
  }

  /** Number a frame, keep it for replay, and send it to every reader. */
  private broadcast<T extends RunStreamEvent['type']>(type: T, payload: Payload<T>): void {
    const entry = this.buffer.append(
      type as DorkOsEventType,
      (frameId, seq) => encodeFrame(type, payload, { seq, frameId }),
      (frame) => frame.length
    );
    for (const reader of this.readers) {
      if (mayHear(reader, type)) reader.write(entry.delivery);
    }
  }

  private heard(event: StreamEvent): void {
    if (event.type === 'text_delta') {
      const delta = (event.data as { text?: unknown }).text;
      if (typeof delta !== 'string' || delta === '') return;
      this.text += delta;
      this.broadcast('run.text', { delta });
    } else if (HELD_EVENTS.has(event.type)) {
      this.broadcast('run.held', {});
    }
  }

  private moved(run: TurnRun): void {
    if (RUN_ENDS.has(run.status)) {
      void this.end(run);
      return;
    }
    const status = statusOf(run);
    const key = JSON.stringify(status);
    if (key === this.lastStatus) return;
    this.lastStatus = key;
    // Back in line after a pause cut its turn: the next attempt writes the reply anew, so
    // nothing of this one is replayed, and a reader is told to drop what it has.
    const again = run.status === 'queued' && this.text !== '';
    if (again) {
      this.text = '';
      this.buffer = new EventReplayBuffer<string>(run.id);
    }
    this.broadcast('run.status', status);
    if (again) this.broadcast('run.text', { delta: '', snapshot: true });
  }

  /** The last frame, numbered once and written to each reader as its own, then close. */
  private async end(run: TurnRun): Promise<void> {
    this.dispose();
    this.broadcast('run.status', statusOf(run));
    const entry = this.buffer.append(
      'run.ended' as DorkOsEventType,
      () => '',
      () => 0
    );
    const numbered = { seq: entry.seq, frameId: entry.frameId };
    await Promise.all(
      [...this.readers].map(async (reader) => {
        const ended = await this.hub.endedOf(run, reader);
        // Gone while its reply was read.
        if (!this.readers.delete(reader)) return;
        reader.write(encodeFrame('run.ended', ended, numbered));
        reader.close();
      })
    );
  }

  /** Stop hearing the run and let the hub forget it. */
  dispose(): void {
    for (const stop of this.stops.splice(0)) stop();
    this.hub.forget(this.run.id, this);
  }
}

/** Every open run stream on this server. */
export class RunStreamHub {
  private readonly channels = new Map<string, RunChannel>();
  /** Open streams, by caller key. */
  private readonly openCounts = new Map<string, number>();

  /**
   * Start with no open streams.
   *
   * @param deps - The direct-send deps: the space face and the reply's read.
   */
  constructor(readonly deps: DirectSendDeps) {}

  /**
   * Take a place for one stream, or `undefined` when the caller or the server
   * holds as many as it may. A door takes it before it sends anything, and
   * gives it back when the stream is over.
   *
   * @param caller - Who is reading.
   * @returns Gives the place back.
   */
  reserve(caller: CallerIdentity): (() => void) | undefined {
    const key = callerKeyOf(caller);
    const mine = this.openCounts.get(key) ?? 0;
    const total = [...this.openCounts.values()].reduce((sum, count) => sum + count, 0);
    if (mine >= STREAMS_PER_CALLER || total >= STREAMS_IN_ALL) return undefined;
    this.openCounts.set(key, mine + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const left = (this.openCounts.get(key) ?? 1) - 1;
      if (left > 0) this.openCounts.set(key, left);
      else this.openCounts.delete(key);
    };
  }

  /**
   * How a run ended and its reply, as this reader may read it (§9.1). A reply
   * that cannot be read is left out, so the stream still ends; `runs.get` reads it later.
   */
  async endedOf(run: TurnRun, reader: RunStreamReader): Promise<Payload<'run.ended'>> {
    const ended = run.ending !== null ? { ending: run.ending } : {};
    const endedAt = run.status === 'ended' || run.status === 'settled' ? run.endedAt : null;
    if (endedAt === null) return ended;
    try {
      return { ...ended, reply: await replyFor(this.deps, { ...run, endedAt }, reader.context) };
    } catch (err) {
      logger.warn('[runs] a run stream could not read its reply', {
        runId: run.id,
        error: err instanceof Error ? err.message : String(err),
      });
      return ended;
    }
  }

  /**
   * Open a reader on a run the caller may read (the route checked it). Sends
   * the replay or the snapshot, then live frames until the run ends.
   *
   * @param run - The run, as the reader check read it.
   * @param reader - Where its frames go.
   * @param lastEventId - The `Last-Event-ID` the reader sent, if any.
   * @returns A function that removes the reader.
   */
  async open(run: TurnRun, reader: RunStreamReader, lastEventId?: string): Promise<() => void> {
    const now = this.deps.port()?.get(run.id) ?? run;
    if (RUN_ENDS.has(now.status)) {
      reader.write(encodeFrame('run.status', statusOf(now)));
      reader.write(encodeFrame('run.ended', await this.endedOf(now, reader)));
      reader.close();
      return () => {};
    }
    let channel = this.channels.get(now.id);
    if (!channel) {
      channel = new RunChannel(this, now);
      this.channels.set(now.id, channel);
    }
    const cursor = parseResumeCursor(lastEventId, undefined, { resourceId: now.id });
    const answer = channel.buffer.resume(cursor);
    if (answer.kind === 'replay') {
      for (const entry of answer.entries) {
        if (mayHear(reader, entry.type)) reader.write(entry.delivery);
      }
    } else {
      reader.write(encodeFrame('run.status', statusOf(now)));
      if (channel.text !== '' && mayHear(reader, 'run.text')) {
        reader.write(encodeFrame('run.text', { delta: channel.text, snapshot: true }));
      }
    }
    channel.readers.add(reader);
    const held = channel;
    return () => {
      held.readers.delete(reader);
    };
  }

  /** Drop a channel once its run ended. */
  forget(runId: string, channel: RunChannel): void {
    if (this.channels.get(runId) === channel) this.channels.delete(runId);
  }
}

let hub: RunStreamHub | undefined;

/**
 * The hub over the deps boot handed in (`setRunStreamDeps`), made on first
 * use, or `undefined` while boot has not.
 */
export function runStreamHub(): RunStreamHub | undefined {
  const deps = runStreamDeps();
  if (!deps) return undefined;
  if (hub?.deps !== deps) hub = new RunStreamHub(deps);
  return hub;
}
