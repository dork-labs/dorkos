/**
 * A per-signature rate limit for crash reports (DOR-5012).
 *
 * One bug in a loop can throw the same error thousands of times a minute.
 * Without a limit, every one of them became a `$exception` request: noise in
 * PostHog Error Tracking, load on the dorkos.ai ingest, and traffic a person
 * who opted in never expected. The server reporter and the desktop app's main
 * process each keep one limiter and ask it before every send.
 *
 * A signature is what PostHog groups on: the surface, the error type and the
 * top in-app frames. Each signature gets a few reports per window, and every
 * signature together gets a few more, so a stream of distinct crashes is
 * bounded too. Memory is bounded: only the newest signatures are remembered.
 *
 * Pure: the clock is passed in, nothing here reads env, config or the network.
 *
 * @module error-rate-limit
 */

import type { ExceptionEvent } from './telemetry-events.js';

/** The defaults: 5 per signature and 30 in all per hour, 200 signatures remembered. */
export const ERROR_RATE_LIMIT_DEFAULTS = {
  perSignature: 5,
  total: 30,
  windowMs: 60 * 60 * 1000,
  maxSignatures: 200,
} as const;

/** How many top frames make up a signature. */
const SIGNATURE_FRAMES = 3;

/** Options for {@link createErrorRateLimiter}; each falls back to {@link ERROR_RATE_LIMIT_DEFAULTS}. */
export interface ErrorRateLimiterOptions {
  /** Reports one signature may send per window. */
  perSignature?: number;
  /** Reports every signature together may send per window. */
  total?: number;
  /** Window length, in milliseconds. */
  windowMs?: number;
  /** How many signatures are remembered at once; the oldest is forgotten first. */
  maxSignatures?: number;
  /** The clock, in milliseconds. Defaults to `Date.now`. */
  now?: () => number;
}

/** Decides whether one more crash report may send. */
export interface ErrorRateLimiter {
  /**
   * Whether `event` may send now. A `true` counts it, so call this only right
   * before the send.
   *
   * @param event - The built, scrubbed crash event.
   */
  allow(event: ExceptionEvent): boolean;
}

/**
 * The grouping key of a crash event: surface, error type and the top in-app
 * frames (the top frames of any kind when none is in-app). Built only from the
 * already-scrubbed event, so it holds nothing the event itself does not.
 *
 * @param event - The built, scrubbed crash event.
 */
export function exceptionSignature(event: ExceptionEvent): string {
  const { surface, $exception_list } = event.properties;
  const first = $exception_list[0];
  const frames = first?.stacktrace.frames ?? [];
  const inApp = frames.filter((frame) => frame.in_app);
  const top = (inApp.length > 0 ? inApp : frames).slice(0, SIGNATURE_FRAMES);
  const places = top.map((f) => `${f.filename}:${f.function}:${f.lineno ?? ''}`);
  return [surface, first?.type ?? '', ...places].join('|');
}

/** A fixed window: when it opened, and how many reports it has let through. */
interface Window {
  start: number;
  count: number;
}

/**
 * Make a rate limiter for one reporter. Fixed windows: a signature's window
 * opens on its first report and lets {@link ErrorRateLimiterOptions.perSignature}
 * through until it ends.
 *
 * @param options - Limits and clock; see {@link ERROR_RATE_LIMIT_DEFAULTS}.
 */
export function createErrorRateLimiter(options: ErrorRateLimiterOptions = {}): ErrorRateLimiter {
  const perSignature = options.perSignature ?? ERROR_RATE_LIMIT_DEFAULTS.perSignature;
  const totalCap = options.total ?? ERROR_RATE_LIMIT_DEFAULTS.total;
  const windowMs = options.windowMs ?? ERROR_RATE_LIMIT_DEFAULTS.windowMs;
  const maxSignatures = options.maxSignatures ?? ERROR_RATE_LIMIT_DEFAULTS.maxSignatures;
  const now = options.now ?? Date.now;
  // A Map keeps insertion order, so its first key is the oldest window.
  const windows = new Map<string, Window>();
  let total: Window = { start: now(), count: 0 };

  return {
    allow(event) {
      const at = now();
      if (at - total.start >= windowMs) total = { start: at, count: 0 };
      if (total.count >= totalCap) return false;
      const signature = exceptionSignature(event);
      let window = windows.get(signature);
      if (!window || at - window.start >= windowMs) {
        windows.delete(signature);
        if (windows.size >= maxSignatures) {
          const oldest = windows.keys().next().value;
          if (oldest !== undefined) windows.delete(oldest);
        }
        window = { start: at, count: 0 };
        windows.set(signature, window);
      }
      if (window.count >= perSignature) return false;
      window.count += 1;
      total.count += 1;
      return true;
    },
  };
}
