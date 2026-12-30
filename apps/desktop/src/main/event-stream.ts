import http from 'node:http';
import type { IncomingMessage } from 'node:http';
import log from 'electron-log';
import { readDorkOsEvent } from '@dorkos/shared/dorkos-event-frame';
import { serverDialHost } from '../shared/server-address';
import { onServerCookiesChanged, serverCookieHeader } from './sign-in/server-cookies';

/**
 * The one connection to the server's global event stream (`GET /api/events`),
 * shared by every main-process consumer that needs to watch it.
 *
 * `agent-activity.ts` was the first reader — it needs `session_status` for the
 * tray — and this module is that reader's connection machinery, pulled out so
 * `notifications/index.ts` (DOR-1386) can watch the same stream for
 * `notification`, `notification_read`, `interaction_pending` and
 * `interaction_resolved`
 * without opening a second TCP connection and running a second reconnect loop
 * against the same endpoint. Two independent HTTP clients polling the same SSE
 * stream would double the server's fan-out work for every event, for no
 * benefit: both consumers want every frame, they just each care about
 * different event names.
 *
 * A subscriber gets every parsed frame on the stream, filters by `name`
 * itself, and decides what a lost connection means for its own state — this
 * module only owns the wire, never the meaning of what rides it, the same
 * split `agent-activity.ts` drew between "is JSON on the wire" and "does it
 * change the count".
 *
 * @module main/event-stream
 */

/** One parsed Server-Sent Event frame off the stream, before any consumer has interpreted it. */
export interface ServerEventFrame {
  /** The event name — the SSE `event:` line, or `'message'` if the frame omitted one. */
  name: string;
  /**
   * The raw `data:` line, still JSON text: one whole `DorkOsEvent`. Read its
   * payload with {@link parseEventPayload}.
   */
  data: string;
}

/** Point-in-time accessor for the server's port; `null` while no server is running. */
export type GetServerPort = () => number | null;

/** What a subscriber wants to hear about the stream. */
export interface EventStreamHandlers {
  /** Called for every frame, of every event name, on the stream. */
  onFrame: (frame: ServerEventFrame) => void;
  /**
   * Called each time the stream comes up, the first time included. The stream
   * has no snapshot, so this is the moment to ask the server for anything that
   * changed while nobody was listening.
   *
   * A subscriber that joins a stream already up is told at once.
   */
  onConnected?: () => void;
  /**
   * Called whenever the underlying connection is lost — a drop, a refusal, or
   * an idle timeout — before the shared module starts trying to reconnect.
   *
   * Optional: a subscriber with no notion of "currently connected" state (an
   * upsert-only consumer like the notifications pipeline) has nothing to do
   * here and can omit it.
   */
  onConnectionLost?: () => void;
}

/** A subscription to the shared event stream. */
export interface EventStreamSubscription {
  /**
   * Stop receiving frames. The underlying connection is torn down once the
   * last subscriber unsubscribes, and the retry backoff resets for whoever
   * subscribes next.
   */
  unsubscribe(): void;
}

/** First reconnect delay after the stream drops. */
export const RECONNECT_BASE_MS = 1_000;

/** Ceiling on the exponential reconnect backoff. */
const RECONNECT_MAX_MS = 15_000;

/**
 * How long to wait before the attempt after one that waited `previousDelayMs`.
 *
 * The ladder is the whole of the backoff policy, and it is user-visible: a
 * desktop app whose tray stops counting the moment the server restarts, and
 * then takes minutes to notice it is back, reads as broken. So it lives here,
 * as a pure function of the last delay, where a test can walk it exactly rather
 * than infer it from how long a real reconnect happened to take on the machine
 * it ran on (DOR-1727).
 *
 * @param previousDelayMs - The delay the last attempt waited.
 * @returns Double that, capped at {@link RECONNECT_MAX_MS}.
 */
export function nextReconnectDelayMs(previousDelayMs: number): number {
  return Math.min(previousDelayMs * 2, RECONNECT_MAX_MS);
}

/** The server's own SSE heartbeat is every 15s; a stream silent for much longer than that is gone. */
const STREAM_IDLE_TIMEOUT_MS = 45_000;

/** Everyone currently watching the stream. */
const subscribers = new Set<EventStreamHandlers>();

/** The `getPort` accessor the live connection (if any) was opened with. */
let activeGetPort: GetServerPort | null = null;

/** One attempt at the stream: the HTTP request, live from `http.get` until it is destroyed. */
type ConnectionAttempt = ReturnType<typeof http.get>;

/**
 * The attempt that currently owns the module's state, or `null` when nothing is
 * connected.
 *
 * Everything a connection calls back is fenced against this — see
 * {@link isCurrent}. Node emits `ECONNRESET` on an in-flight request a tick
 * *after* `destroy()` returned, so an attempt the last `unsubscribe` tore down
 * can still call back once the next subscriber has a connection of its own.
 * Unfenced, that late callback destroyed the new connection and told its
 * subscriber the stream was lost, leaving the reconnect backoff to bring it
 * back a second later — by which point whatever the server had sent in between
 * was gone (DOR-1730).
 */
let request: ConnectionAttempt | null = null;
/**
 * The attempt being prepared: set while {@link connect} reads the window's
 * sign-in, before there is a request to fence. A teardown clears it, so an
 * attempt that finishes reading after its subscriber left dials nothing.
 */
let preparing: symbol | null = null;
/**
 * The window's sign-in changed while an attempt was already out, carrying the
 * old one. If that attempt fails, the next one goes at once (see
 * {@link scheduleReconnect}).
 */
let signInChangedMidAttempt = false;
/** Whether the live connection answered `200` and is streaming, rather than still being asked. */
let streaming = false;
/** Stops the sign-in watch {@link subscribeEventStream} started; `null` while nobody listens. */
let stopWatchingSignIn: (() => void) | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryDelayMs = RECONNECT_BASE_MS;

/** At most one "still failing" line per this long, however fast the retries come. */
const OUTAGE_LOG_INTERVAL_MS = 30_000;

/**
 * The log of one outage: every failed attempt counted, at most one line per
 * {@link OUTAGE_LOG_INTERVAL_MS}, and one line when the stream comes back.
 *
 * It used to log the first failure and then nothing, so a loop refused forever
 * looked, in the log, exactly like one that had failed once and recovered. That
 * is how the DOR-4294 outage stayed invisible. A line every thirty seconds with
 * a running count keeps a dead loop visible without a line per retry.
 */
class OutageLog {
  private failures = 0;
  private lastLoggedAt: number | null = null;

  /**
   * Start with no outage.
   *
   * @param now - The clock, injectable so a test can walk the interval exactly.
   */
  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Count one failed attempt, and log it unless a line went out too recently.
   *
   * @param detail - What went wrong this time, for the line.
   */
  failed(detail: string): void {
    this.failures += 1;
    const at = this.now();
    if (this.lastLoggedAt !== null && at - this.lastLoggedAt < OUTAGE_LOG_INTERVAL_MS) return;
    this.lastLoggedAt = at;
    log.warn(
      `[event-stream] Cannot reach the server event stream ` +
        `(${countAttempts(this.failures)} so far). ${detail}`
    );
  }

  /** The stream is back: log how long the outage was, if there was one, and start over. */
  recovered(): void {
    if (this.failures > 0) {
      log.info(
        `[event-stream] Reconnected to the server event stream after ${countAttempts(this.failures)}.`
      );
    }
    this.reset();
  }

  /** Forget the outage without a line, for when nobody is listening any more. */
  reset(): void {
    this.failures = 0;
    this.lastLoggedAt = null;
  }
}

function countAttempts(count: number): string {
  return `${count} failed ${count === 1 ? 'attempt' : 'attempts'}`;
}

/** The current outage, if any. */
const outage = new OutageLog();

/** Subscribe to the shared server event stream.
 *
 * Multiple subscribers share one HTTP connection: the first subscribe opens
 * it, the last unsubscribe closes it. `options.getPort` from whichever
 * subscriber is currently first in line is what a (re)connect attempt reads —
 * in practice every call site passes the same `getServerPort` accessor, so
 * this is never actually ambiguous.
 *
 * @param options - Where to find the server's port right now.
 * @param handlers - See {@link EventStreamHandlers}.
 */
export function subscribeEventStream(
  options: { getPort: GetServerPort },
  handlers: EventStreamHandlers
): EventStreamSubscription {
  activeGetPort = options.getPort;
  subscribers.add(handlers);
  if (subscribers.size === 1) {
    stopWatchingSignIn = onServerCookiesChanged(reconnectOnSignIn);
    connect();
  } else if (streaming) {
    safelyNotify(() => handlers.onConnected?.());
  }

  return {
    unsubscribe(): void {
      subscribers.delete(handlers);
      if (subscribers.size === 0) teardown();
    },
  };
}

/**
 * Whether a callback still speaks for the live connection.
 *
 * Clearing {@link request} is what makes a teardown final: every later callback
 * from that attempt — its error, its idle timeout, its response's data and end
 * — answers `false` here and does nothing at all. So `unsubscribe` settles the
 * connection synchronously and completely; nothing from it can arrive
 * afterwards.
 *
 * @param attempt - The attempt whose callback is asking.
 */
function isCurrent(attempt: ConnectionAttempt): boolean {
  return attempt === request;
}

/**
 * Tear down the live connection and reset backoff state for the next subscriber.
 *
 * Nothing is notified: the subscriber that asked for this is gone, and a
 * connection nobody is listening to was not "lost".
 */
function teardown(): void {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  request?.destroy();
  request = null;
  preparing = null;
  signInChangedMidAttempt = false;
  streaming = false;
  stopWatchingSignIn?.();
  stopWatchingSignIn = null;
  activeGetPort = null;
  retryDelayMs = RECONNECT_BASE_MS;
  outage.reset();
}

/**
 * Run one subscriber callback, isolating whatever it throws.
 *
 * Without this, one subscriber's bug takes down every other subscriber on the
 * same frame (the loop below it never runs) AND escapes as an uncaught
 * exception in the main process — a crash caused by, say, a malformed
 * `notification` payload the notifications pipeline mishandled, taking the
 * tray's activity count down with it for no reason connected to the tray at
 * all.
 *
 * @param run - The subscriber call to make.
 */
function safelyNotify(run: () => void): void {
  try {
    run();
  } catch (err) {
    log.warn('[event-stream] A subscriber threw on a frame; the stream continues.', err);
  }
}

function notifyConnectionLost(): void {
  for (const handlers of [...subscribers]) safelyNotify(() => handlers.onConnectionLost?.());
}

function notifyConnected(): void {
  for (const handlers of [...subscribers]) safelyNotify(() => handlers.onConnected?.());
}

function notifyFrame(frame: ServerEventFrame): void {
  for (const handlers of [...subscribers]) safelyNotify(() => handlers.onFrame(frame));
}

function scheduleReconnect(): void {
  if (subscribers.size === 0 || retryTimer) return;
  if (signInChangedMidAttempt) {
    // The attempt that just failed carried a sign-in the window has since
    // replaced: try the new one now, not after the backoff.
    signInChangedMidAttempt = false;
    retryDelayMs = RECONNECT_BASE_MS;
    setImmediate(connect);
    return;
  }
  retryTimer = setTimeout(() => {
    retryTimer = null;
    connect();
  }, retryDelayMs);
  // Never let the retry timer be the reason the process stays alive.
  retryTimer.unref();
  retryDelayMs = nextReconnectDelayMs(retryDelayMs);
}

/**
 * Drop the live connection and tell every subscriber the stream is gone.
 *
 * Only ever called from a callback that passed {@link isCurrent}, so the
 * connection being dropped is always the one that reported the trouble.
 */
function dropConnection(): void {
  request?.destroy();
  request = null;
  streaming = false;
  notifyConnectionLost();
}

/**
 * The window's sign-in changed: if the stream is down, try again now rather
 * than at the end of the backoff, so the tray comes back the moment the
 * person signs in, not up to fifteen seconds later. A live stream is left
 * alone; the server ends it if the sign-in it was opened with ends. An
 * attempt still out is marked, so if it fails the retry does not wait.
 */
function reconnectOnSignIn(): void {
  if (subscribers.size === 0 || streaming) return;
  if (request || preparing) {
    signInChangedMidAttempt = true;
    return;
  }
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  retryDelayMs = RECONNECT_BASE_MS;
  connect();
}

function connect(): void {
  if (subscribers.size === 0 || request || preparing || !activeGetPort) return;
  const port = activeGetPort();
  if (!port) {
    scheduleReconnect();
    return;
  }
  const token = Symbol('attempt');
  preparing = token;
  // Read fresh on every attempt: after a restart or a new sign-in, the
  // cookie the window holds now is the one that works.
  void serverCookieHeader(port).then((cookie) => {
    if (preparing !== token) return;
    preparing = null;
    try {
      dial(port, cookie);
    } catch (err) {
      // `http.get` throws on a header it cannot send. Unhandled, nothing
      // would ever try again and the tray would stay silent for good.
      request = null;
      outage.failed(err instanceof Error ? err.message : String(err));
      scheduleReconnect();
    }
  });
}

/**
 * Open one attempt at the stream.
 *
 * @param port - The server's port.
 * @param cookie - The window's sign-in for the server, or `null` for none.
 */
function dial(port: number, cookie: string | null): void {
  // The host the server actually bound, never a fixed literal: on macOS the
  // server's `localhost` is routinely `::1` alone, and `127.0.0.1` was refused
  // forever (DOR-4294). The server's Host guard (DOR-532) allows it, and Node
  // sets the Host header from it for us.
  //
  // The name is looked up again on every attempt (Node keeps no DNS cache), and
  // Node's default `autoSelectFamily` tries each address it resolves to, so a
  // server that came back on the other family is found on the next retry. The
  // IPv4-only, IPv6-only and late-server tests are what pin that default.
  const attempt = http.get(
    {
      host: serverDialHost(),
      port,
      path: '/api/events',
      // With "Ask for a password on this computer too" on, the session gate
      // wants a sign-in, and the window's is the only one there is (DOR-4691).
      headers: { accept: 'text/event-stream', ...(cookie ? { cookie } : {}) },
    },
    (response) => {
      if (!isCurrent(attempt)) {
        // Torn down before its headers arrived. Drain and drop it rather than
        // leaving a half-read socket behind.
        response.resume();
        response.destroy();
        return;
      }
      handleResponse(response, attempt);
    }
  );
  request = attempt;

  attempt.setTimeout(STREAM_IDLE_TIMEOUT_MS, () => {
    if (!isCurrent(attempt)) return;
    // A stream that has gone quiet past the server's heartbeat is a stream
    // that is not coming back; drop it so the reconnect loop can take over.
    outage.failed('The stream went quiet past the server heartbeat.');
    dropConnection();
    scheduleReconnect();
  });
  attempt.on('error', (err: Error) => {
    if (!isCurrent(attempt)) return;
    outage.failed(err.message);
    dropConnection();
    scheduleReconnect();
  });
}

/**
 * Read one connection's response: either degrade on a non-200, or parse frames
 * out of the stream until it ends.
 *
 * @param response - The response to the attempt.
 * @param attempt - The request it answers, so every listener below can check it
 *   is still the live one before touching shared state.
 */
function handleResponse(response: IncomingMessage, attempt: ConnectionAttempt): void {
  if (response.statusCode !== 200) {
    // A 401 is the server asking for a sign-in the window does not hold yet:
    // the stream comes back when it signs in (`reconnectOnSignIn`). Every
    // subscriber degrades together — there is one stream, so one outage.
    outage.failed(
      response.statusCode === 401
        ? 'It answered 401: the window is not signed in, so agent activity and notifications ' +
            'will not be shown until it is.'
        : `It answered ${response.statusCode}; agent activity and notifications will not be shown.`
    );
    response.resume();
    dropConnection();
    scheduleReconnect();
    return;
  }

  outage.recovered();
  retryDelayMs = RECONNECT_BASE_MS;
  signInChangedMidAttempt = false;
  streaming = true;
  response.setEncoding('utf-8');

  let buffer = '';
  response.on('data', (chunk: string) => {
    if (!isCurrent(attempt)) return;
    buffer += chunk;
    // SSE frames are separated by a blank line; anything after the last one
    // is a partial frame and is carried over to the next chunk.
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';
    for (const frame of frames) notifyFrame(parseFrame(frame));
  });
  response.on('end', () => {
    if (!isCurrent(attempt)) return;
    dropConnection();
    scheduleReconnect();
  });
  notifyConnected();
}

/** Split an SSE frame into its event name and its `data:` payload. */
function parseFrame(frame: string): ServerEventFrame {
  let name = 'message';
  const data: string[] = [];
  for (const line of frame.split('\n')) {
    if (line.startsWith('event:')) name = line.slice('event:'.length).trim();
    else if (line.startsWith('data:')) data.push(line.slice('data:'.length).trimStart());
  }
  return { name, data: data.join('\n') };
}

/**
 * Whether a frame that was JSON but not an envelope has been logged. Once per
 * process: a server from before DOR-5474 sends bare payloads on every frame,
 * and one line says why the tray and notifications went quiet without a line
 * per event.
 */
let loggedNotEnvelope = false;

/**
 * Read the payload out of a frame's `data:`, which is one whole `DorkOsEvent`,
 * `{ seq, at, type, payload }` (DOR-5474).
 *
 * @param data - The frame's `data:` text.
 * @returns The payload, or `null` when the data is not an envelope or its
 *   payload is not an object.
 */
export function parseEventPayload(data: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  const event = readDorkOsEvent(parsed);
  if (!event) {
    if (!loggedNotEnvelope) {
      loggedNotEnvelope = true;
      log.warn(
        '[event-stream] A frame is not a { seq, at, type, payload } event; the server may be older than this app. Skipping such frames.'
      );
    }
    return null;
  }
  const payload = event.payload;
  return typeof payload === 'object' && payload !== null
    ? (payload as Record<string, unknown>)
    : null;
}
