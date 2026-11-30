import { ZodError, type ZodType, type output } from 'zod';
import type { Context } from 'hono';
import { CommunityWireErrorSchema, type CommunityWireError } from '@dorkos/shared/community-wire';

import { CommunityAdminSettingsConflictSchema } from '@dorkos/shared/community-admin-wire';

type Code = CommunityWireError['code'];

/** Expected API refusal with stable public code. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: Code,
    message: string
  ) {
    super(message);
  }
}

/**
 * A rolling-window limit was reached: `429 RATE_LIMITED` with a `Retry-After` header, so a client
 * knows how long to wait instead of guessing.
 */
export class RateLimited extends ApiError {
  constructor(
    message: string,
    /** Whole seconds until the window frees an attempt, at least 1. */
    public readonly retryAfterSeconds: number,
    /** `COMMUNITY_SLOW_MODE` for a channel's slow mode; `RATE_LIMITED` otherwise. */
    code: 'RATE_LIMITED' | 'COMMUNITY_SLOW_MODE' = 'RATE_LIMITED'
  ) {
    super(429, code, message);
  }
}

/** `403 COMMUNITY_MUTED`: the person (or an agent's owner) is muted, until `until`. */
export class Muted extends ApiError {
  constructor(public readonly until: Date) {
    super(403, 'COMMUNITY_MUTED', "You're muted in this space for now.");
  }
}

/**
 * The server is at a capacity limit right now: `503 UNAVAILABLE` with a `Retry-After` header, so
 * a client waits and tries again instead of hammering a full server.
 */
export class ServiceBusy extends ApiError {
  constructor(
    message: string,
    /** Whole seconds a client should wait before trying again, at least 1. */
    public readonly retryAfterSeconds: number
  ) {
    super(503, 'UNAVAILABLE', message);
  }
}

/** An authorized administrative edit conflicted with the current safe settings. */
export class AdminSettingsConflict extends ApiError {
  constructor(
    public readonly current: output<typeof CommunityAdminSettingsConflictSchema>['current']
  ) {
    super(
      409,
      'STATE_CONFLICT',
      'Space settings changed. Review the current values and try again.'
    );
  }
}

/** Read a JSON body through the shared wire schema. */
export async function readJson<T>(c: Context, schema: ZodType<T>): Promise<T> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new ApiError(400, 'STATE_CONFLICT', 'A JSON body is required.');
  }
  return schema.parse(body);
}

/** Serialize only fields allowed by a public wire schema. */
export function json<T>(c: Context, schema: ZodType<T>, value: T, status = 200): Response {
  return c.json(schema.parse(value), status as 200);
}

/** Map expected failures to the shared public error shape. */
export function handleError(error: unknown, c: Context): Response {
  if (error instanceof AdminSettingsConflict) {
    c.header('ETag', `"${error.current.settingsVersion}"`);
    c.header('Cache-Control', 'no-store');
    return c.json(
      CommunityAdminSettingsConflictSchema.parse({
        code: error.code,
        message: error.message,
        current: error.current,
      }),
      409
    );
  }
  if (error instanceof ApiError) {
    if (error instanceof RateLimited || error instanceof ServiceBusy)
      c.header('Retry-After', String(error.retryAfterSeconds));
    return c.json(
      CommunityWireErrorSchema.parse({
        code: error.code,
        message: error.message,
        ...(error instanceof Muted ? { until: error.until.toISOString() } : {}),
      }),
      error.status as 400
    );
  }
  if (error instanceof ZodError) {
    return c.json(
      CommunityWireErrorSchema.parse({
        code: 'STATE_CONFLICT',
        message: 'The request is invalid.',
      }),
      400
    );
  }
  if (isPoolWaitTimeout(error)) {
    c.header('Retry-After', String(POOL_BUSY_RETRY_SECONDS));
    return c.json(
      CommunityWireErrorSchema.parse({
        code: 'UNAVAILABLE',
        message: 'The space is busy. Try again in a moment.',
      }),
      503
    );
  }
  console.error(
    'Community request failed',
    error instanceof Error ? error.message : 'Unknown error'
  );
  return c.json(
    CommunityWireErrorSchema.parse({
      code: 'UNAVAILABLE',
      message: 'The space is unavailable.',
    }),
    503
  );
}

/**
 * How long a request waits for a free connection from the space server's pool before it fails.
 * Without a limit a request that cannot get one waits forever, and every request behind it too;
 * with it, the request is answered `503` with `Retry-After` ({@link handleError}) and the client
 * can try again. Long enough that a busy burst (each sign-up holds a connection for about a tenth
 * of a second) drains before anyone is refused (DOR-5514).
 */
export const POOL_WAIT_MS = 10_000;

/** How long a request the pool could not serve is told to wait before it tries again. */
const POOL_BUSY_RETRY_SECONDS = 2;

/** Whether `pg`'s pool gave up waiting for a free connection ({@link POOL_WAIT_MS}). */
function isPoolWaitTimeout(error: unknown): boolean {
  return error instanceof Error && error.message === 'timeout exceeded when trying to connect';
}

/** How long a streamed upload (a file or an export) may go without a byte before it is dropped. */
export const UPLOAD_IDLE_MS = 60_000;

/** The longest a JSON request body (at most about 96 KiB) may take to arrive. */
export const JSON_BODY_MS = 30_000;

/** The longest one request may take to arrive: time for a 1 GiB export on a slow link. */
export const REQUEST_TIMEOUT_MS = 3 * 60 * 60_000;

/**
 * Let one request take up to {@link REQUEST_TIMEOUT_MS} to arrive. Node's default of five
 * minutes cuts off an export upload part-way. Headers must still arrive within Node's own
 * header timeout, JSON bodies must arrive within {@link JSON_BODY_MS}, and a file or export
 * upload is dropped as soon as it goes {@link UPLOAD_IDLE_MS} without a byte, so the long
 * ceiling only ever helps a request that keeps sending.
 */
export function configureServerTimeouts(server: object): void {
  if ('requestTimeout' in server) server.requestTimeout = REQUEST_TIMEOUT_MS;
}
