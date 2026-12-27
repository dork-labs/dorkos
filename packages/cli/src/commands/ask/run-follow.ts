/**
 * Follow one run's stream, `GET /api/runs/{runId}/events` (spec
 * `send-to-an-agent` §9.2, §9.3): print the reply as it is written, and exit by
 * how the run ended.
 *
 * The stream is Server-Sent Events; every frame is the `DorkOsEvent` envelope
 * `{ seq, at, type, payload }`. A dropped stream is opened again with the last
 * `id:` it carried as `Last-Event-ID`, so the server sends the gap, or, when the
 * gap is gone from its buffer, a `run.text` with `snapshot: true` that replaces
 * the text so far. Nothing here ends a follow for time: a run that takes three
 * hours still ends with its reply (P11). Only the run ending, a refusal to read
 * it, or Ctrl-C does.
 *
 * An agent is sent no `run.text`: it reads the reply once, in `run.ended`, so a
 * follow by an agent says so when the run starts and then stays quiet.
 *
 * @module commands/ask/run-follow
 */
import type { RunRead, RunStreamEvent } from '@dorkos/shared/agent-send-schemas';
import type { RunEnding, RunStatus } from '@dorkos/shared/run-schemas';
import { ApiError, apiCall, apiRequest, agentTokenUse } from '../../lib/api-client.js';
import { jsonText, plainFor, printErrorLine, printLine } from '../../lib/plain-text.js';
import { printSendError } from './send-error.js';

/** A run id, as `runs.get` takes it: a ULID. */
const RUN_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/u;

/** The prefix of a run's reference. */
const RUN_REF_PREFIX = 'dork:turn:';

/** Statuses a server answers while it cannot answer yet; worth trying again. */
const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

/**
 * Whether a failed call is worth trying again: the connection failed or
 * dropped, or the server answered that it cannot answer yet.
 *
 * @param err - What the call threw.
 */
export function isRetryable(err: unknown): boolean {
  return !(err instanceof ApiError) || RETRYABLE_STATUSES.has(err.status);
}

/** The exit code for Ctrl-C: the run goes on, this command stops following it. */
const INTERRUPTED_EXIT = 130;

/** How each ending that is not a reply reads, after "The run ". */
const ENDING_WORDS: Record<Exclude<RunEnding, 'completed'>, string> = {
  failed: 'failed',
  stopped: 'was stopped',
  limited: 'hit a usage limit',
  refused: 'was refused by its runtime',
  shutdown: 'stopped when DorkOS shut down',
  process_died: 'stopped: its process ended',
  lost_contact: 'lost contact with its computer',
};

/**
 * The run id inside a run's reference or id, for a path.
 *
 * @param run - A run id, or its `dork:turn:` reference.
 * @returns The id, or `null` when it is neither.
 */
export function runIdOf(run: string): string | null {
  const id = run.startsWith(RUN_REF_PREFIX) ? run.slice(RUN_REF_PREFIX.length) : run;
  return RUN_ID.test(id) ? id : null;
}

/**
 * The line Ctrl-C prints: the run goes on, and how to read or stop it.
 *
 * @param run - The run's reference.
 */
function stillRunningLine(run: string): string {
  return `Still running. Read it later: dorkos run show ${run}. Stop it: dorkos run stop ${run}.`;
}

/**
 * How long to wait before an attempt to reach the server again: half a second,
 * doubling, at most 30 seconds. Never a limit on how many.
 *
 * @param attempt - 1 for the first retry.
 */
export function retryDelayMs(attempt: number): number {
  return Math.min(30_000, 500 * 2 ** Math.max(0, attempt - 1));
}

/**
 * Wait `ms`, or less when the signal aborts.
 *
 * @param ms - How long to wait.
 * @param signal - Ends the wait early.
 */
export function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });
}

/** One SSE frame: its `id:` when it has one, and its `data:`. */
interface SseFrame {
  id?: string;
  data: string;
}

/** One SSE block (the lines before a blank line) as a frame, or `null` for a comment. */
function parseBlock(block: string): SseFrame | null {
  let id: string | undefined;
  const data: string[] = [];
  for (const line of block.split('\n')) {
    if (line === '' || line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /u, '');
    if (field === 'id') id = value;
    else if (field === 'data') data.push(value);
  }
  if (data.length === 0) return null;
  return { ...(id !== undefined ? { id } : {}), data: data.join('\n') };
}

/** The frames of an SSE body, as they arrive. */
async function* readFrames(body: ReadableStream<Uint8Array>): AsyncGenerator<SseFrame> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n?/gu, '\n');
      let end = buffer.indexOf('\n\n');
      while (end !== -1) {
        const frame = parseBlock(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
        if (frame) yield frame;
        end = buffer.indexOf('\n\n');
      }
    }
  } finally {
    // Leaving early (the run ended, or Ctrl-C) closes the connection too.
    void reader.cancel().catch(() => {});
  }
}

/** How a follow is tuned: tests shorten the wait between attempts. */
export interface FollowOptions {
  /** Print each event as one JSON line instead of the reply. */
  json: boolean;
  /** Aborts the follow (Ctrl-C); the run goes on. */
  signal: AbortSignal;
  /** How long to wait before reconnect attempt `n`. Defaults to {@link retryDelayMs}. */
  retryDelay?: (attempt: number) => number;
}

/** What a follow has printed and heard so far. */
class FollowState {
  /** The reply text printed so far, as a snapshot would replace it. */
  shown = '';
  status: RunStatus | undefined;
  /** The run completed, but nothing was printed and its end carried no reply to print. */
  replyMissing = false;
  private waiting: string | undefined;
  /** An agent was told that its reply comes whole, at the end. */
  private toldReplyComesLast = false;

  constructor(private readonly json: boolean) {}

  /** Print one event; the exit code once it is `run.ended`, else `undefined`. */
  take(event: RunStreamEvent): number | undefined {
    if (this.json) process.stdout.write(`${jsonText(event)}\n`);
    switch (event.type) {
      case 'run.status': {
        this.status = event.payload.status;
        const waiting = event.payload.waiting;
        if (!this.json && waiting !== undefined && waiting !== this.waiting) {
          printErrorLine(`Waiting: ${waiting.replaceAll('_', ' ')}.`);
        }
        this.waiting = waiting;
        this.sayReplyComesLast();
        return undefined;
      }
      case 'run.text':
        this.text(event.payload.delta, event.payload.snapshot === true);
        return undefined;
      case 'run.held':
        if (!this.json) console.error('An action waits for a person. Answer it in the app.');
        return undefined;
      case 'run.ended':
        return this.ended(event.payload);
    }
  }

  /** Tell an agent once, when the run is working, that no words come before the end. */
  private sayReplyComesLast(): void {
    if (this.json || this.toldReplyComesLast || agentTokenUse() !== 'sent') return;
    if (this.status !== 'started' && this.status !== 'running') return;
    this.toldReplyComesLast = true;
    console.error('Working. The reply comes when the run ends.');
  }

  /** A delta adds to the text; a snapshot replaces it, printing only what is new. */
  private text(delta: string, snapshot: boolean): void {
    if (!snapshot) {
      this.write(delta);
      this.shown += delta;
      return;
    }
    // A terminal cannot take back what it printed: when the snapshot carries on
    // from it, print the rest; otherwise start the snapshot on a fresh line.
    if (delta.startsWith(this.shown)) this.write(delta.slice(this.shown.length));
    else this.write(`${this.shown === '' ? '' : '\n'}${delta}`);
    this.shown = delta;
  }

  private write(text: string): void {
    if (!this.json && text !== '') process.stdout.write(plainFor(text, process.stdout));
  }

  /** Close the reply's line before anything else is printed. */
  endLine(): void {
    if (!this.json && this.shown !== '' && !this.shown.endsWith('\n')) {
      process.stdout.write('\n');
    }
  }

  private ended(payload: Extract<RunStreamEvent, { type: 'run.ended' }>['payload']): number {
    // A stream opened after the run ended carries no words: print the reply it read.
    const text = payload.reply?.text;
    if (this.shown === '' && typeof text === 'string') {
      this.write(text);
      this.shown = text;
    }
    this.endLine();
    const ending = payload.ending;
    this.replyMissing = ending === 'completed' && this.shown === '' && !payload.reply;
    if (ending === 'completed' || (ending === undefined && payload.reply !== undefined)) {
      return 0;
    }
    console.error(`The run ${howItEnded(ending, this.status)}.`);
    return 1;
  }
}

/** How a run that did not end in a reply ended, after "The run ". */
function howItEnded(ending: RunEnding | undefined, status: RunStatus | undefined): string {
  if (ending !== undefined && ending !== 'completed') return ENDING_WORDS[ending];
  if (status === 'superseded') return 'was replaced by a newer run';
  if (status === 'cancelled') return 'was cancelled';
  return 'ended without a reply';
}

/** Open the run's stream, from where it left off when `lastEventId` is set. */
async function openStream(
  id: string,
  lastEventId: string | undefined,
  signal: AbortSignal
): Promise<ReadableStream<Uint8Array>> {
  const res = await apiRequest(
    'GET',
    `/api/runs/${id}/events`,
    undefined,
    {
      Accept: 'text/event-stream',
      ...(lastEventId !== undefined ? { 'Last-Event-ID': lastEventId } : {}),
    },
    signal
  );
  if (!res.body) throw new Error('The stream had no body.');
  return res.body;
}

/**
 * Print a completed run's reply by reading the run: its stream's last event
 * carries none when the server could not read the chat at that moment.
 */
async function printReplyOf(id: string, ref: string): Promise<number> {
  const read = await apiCall<RunRead>('GET', `/api/runs/${id}`).catch(() => undefined);
  if (read?.reply) {
    if (read.reply.text) printLine(read.reply.text);
    return 0;
  }
  console.error(`The run ended, but its reply could not be read. Try: dorkos run show ${ref}.`);
  return 1;
}

/**
 * Follow a run until it ends, printing its reply (or, with `json`, each event).
 *
 * @param run - The run's `dork:turn:` reference (or its id).
 * @param options - Output mode, the Ctrl-C signal and the retry wait.
 * @returns The exit code: 0 a reply, 1 a run that did not end in one or could
 *   not be read, 130 on Ctrl-C (the run goes on).
 */
export async function followRun(run: string, options: FollowOptions): Promise<number> {
  const id = runIdOf(run);
  if (id === null) {
    console.error(`Error: '${run}' is not a run. Use its dork:turn: reference.`);
    return 1;
  }
  const ref = `${RUN_REF_PREFIX}${id}`;
  const { signal } = options;
  const delay = options.retryDelay ?? retryDelayMs;
  const state = new FollowState(options.json);
  let lastEventId: string | undefined;
  let attempt = 0;

  const interrupted = (): number => {
    state.endLine();
    console.error(stillRunningLine(ref));
    return INTERRUPTED_EXIT;
  };

  for (;;) {
    if (signal.aborted) return interrupted();
    try {
      for await (const frame of readFrames(await openStream(id, lastEventId, signal))) {
        attempt = 0;
        if (frame.id !== undefined) lastEventId = frame.id;
        const exit = state.take(JSON.parse(frame.data) as RunStreamEvent);
        if (exit === undefined) continue;
        return state.replyMissing && !options.json ? await printReplyOf(id, ref) : exit;
      }
    } catch (err) {
      if (signal.aborted) return interrupted();
      if (!isRetryable(err)) {
        state.endLine();
        printSendError(err);
        return 1;
      }
    }
    // The stream closed or dropped before `run.ended`: open it again where it left off.
    attempt += 1;
    // Only on stderr: the reply on stdout carries on unbroken once the stream is back.
    if (attempt === 1 && !options.json) console.error('Lost the stream. Reconnecting...');
    await pause(delay(attempt), signal);
  }
}
