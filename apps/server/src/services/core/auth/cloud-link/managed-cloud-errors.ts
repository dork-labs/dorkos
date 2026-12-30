/**
 * What a managed-cloud call that failed says: its typed error, and the one log
 * line it writes. No token, argument, answer or query string reaches either.
 *
 * @module services/core/auth/cloud-link/managed-cloud-errors
 */
import { ZodError } from 'zod';
import { ManagedConnectorErrorBodySchema } from '@dorkos/shared/connector-managed-schemas';
import { logger } from '../../../../lib/logger.js';

/** Stable managed-cloud refusal categories used by durable local recovery. */
export type ManagedConnectorCloudErrorCode =
  | 'unauthorized'
  | 'permission_upgrade_required'
  | 'not_found'
  | 'conflict'
  | 'unavailable'
  | 'network_error'
  | 'request_failed'
  | 'invalid_response';

/** What one managed-cloud refusal carries beside its category, for logs and route mapping. */
export interface ManagedConnectorCloudErrorOptions extends ErrorOptions {
  /** The HTTP status the cloud answered with, when it answered at all. */
  status?: number;
  /** The cloud's own `error` code from its refusal body. */
  cloudCode?: string;
  /** The cloud's own `reason`, capped at 200 characters and never put in `message`. */
  reason?: string;
  /** The HTTP method of the refused request. */
  method?: string;
  /** No query string; a cursor or token must never reach a log line. */
  path?: string;
  /** `invalid_response` only. Zod issue paths, never the values that failed. */
  issuePaths?: string[];
  /** The time limit ran out before the whole answer was read. */
  timedOut?: boolean;
}

/** Safe managed-cloud error whose message never includes a hosted response body or token. */
export class ManagedConnectorCloudError extends Error {
  /** The stable refusal category. */
  readonly code: ManagedConnectorCloudErrorCode;
  /** The HTTP status the cloud answered with, when it answered at all. */
  readonly status?: number;
  /** The cloud's own `error` code from its refusal body. */
  readonly cloudCode?: string;
  /** The cloud's own `reason`, capped at 200 characters. */
  readonly reason?: string;
  /** The HTTP method of the refused request. */
  readonly method?: string;
  /** The refused request's path, without its query string. */
  readonly path?: string;
  /** Zod issue paths for an `invalid_response`, never the values that failed. */
  readonly issuePaths?: string[];
  /** Whether the time limit ran out before the whole answer was read. */
  readonly timedOut?: boolean;

  /** Construct one typed managed-cloud refusal. */
  constructor(code: ManagedConnectorCloudErrorCode, options?: ManagedConnectorCloudErrorOptions) {
    super(managedConnectorCloudErrorMessage(code), options);
    this.name = 'ManagedConnectorCloudError';
    this.code = code;
    this.status = options?.status;
    this.cloudCode = options?.cloudCode;
    this.reason = options?.reason?.slice(0, 200);
    this.method = options?.method;
    this.path = options?.path?.split('?')[0];
    this.issuePaths = options?.issuePaths;
    this.timedOut = options?.timedOut;
  }
}

/** Local token absence proves that no hosted request has been dispatched. */
export class ManagedConnectorLinkRequiredError extends ManagedConnectorCloudError {
  /** Preserve the unauthorized category for existing account recovery consumers. */
  constructor() {
    super('unauthorized');
    this.name = 'ManagedConnectorLinkRequiredError';
  }
}

function managedConnectorCloudErrorMessage(code: ManagedConnectorCloudErrorCode): string {
  switch (code) {
    case 'unauthorized':
      return 'This computer isn’t linked to your DorkOS account anymore.';
    case 'permission_upgrade_required':
      return 'Your DorkOS account link needs updating. Link this computer again in Settings › DorkOS account.';
    case 'not_found':
      return 'DorkOS’s servers couldn’t find this request.';
    case 'conflict':
      return 'DorkOS’s servers turned this down because it clashed with another change.';
    case 'unavailable':
      return 'DorkOS’s servers aren’t answering right now.';
    case 'network_error':
      return 'Couldn’t reach DorkOS’s servers.';
    case 'invalid_response':
      return 'DorkOS’s servers sent back an answer that didn’t make sense.';
    case 'request_failed':
      return 'DorkOS’s servers turned the request down.';
  }
}

/** Which managed-cloud call failed, for the one log line each failure writes. */
export interface ManagedCloudRequest {
  /** A short label naming the calling function, e.g. `catalog`. */
  kind: string;
  method: string;
  path: string;
}

/**
 * Write the one log line a managed-cloud refusal gets. Never throws. The path
 * loses its query string and the reason is capped, so a cursor, token, or long
 * hosted message never reaches the log.
 */
function logManagedCloudRefusal(details: {
  kind: string;
  method: string;
  path: string;
  status?: number;
  cloudCode?: string;
  reason?: string;
  code: ManagedConnectorCloudErrorCode;
  timedOut?: boolean;
  errorName?: string;
  causeCode?: string;
}): void {
  try {
    logger.warn('[CloudLink] Managed cloud request refused', {
      ...details,
      path: details.path.split('?')[0],
      reason: details.reason?.slice(0, 200),
    });
  } catch {
    // Logging must never turn a refusal into a different failure.
  }
}

/** Log and build the error for a success status whose body failed its schema. */
function unexpectedManagedCloudAnswer(
  error: unknown,
  response: Response,
  request: ManagedCloudRequest
): ManagedConnectorCloudError {
  const issuePaths =
    error instanceof ZodError ? error.issues.map((issue) => issue.path.join('.')) : undefined;
  try {
    logger.warn('[CloudLink] Managed cloud answered something unexpected', {
      kind: request.kind,
      status: response.status,
      issuePaths,
    });
  } catch {
    // Logging must never turn a refusal into a different failure.
  }
  return new ManagedConnectorCloudError('invalid_response', {
    status: response.status,
    issuePaths,
    method: request.method,
    path: request.path,
  });
}

/** What went wrong underneath, by name and system code only: a message can hold anything. */
function failureNames(error: unknown): { errorName?: string; causeCode?: string } {
  if (!(error instanceof Error)) return {};
  const cause = error.cause as { code?: unknown } | null | undefined;
  const code = cause?.code;
  return {
    errorName: error.name,
    ...(typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? { causeCode: code } : {}),
  };
}

/**
 * Log and build the error for a request whose answer never came, or was not all read.
 *
 * @param error - What the request or the read of its body threw
 * @param request - Which call it was
 * @param read - `status` when the headers did arrive; `timedOut` when the time limit ran out
 */
export function managedCloudNetworkError(
  error: unknown,
  request: ManagedCloudRequest,
  read: { status?: number; timedOut?: boolean } = {}
): ManagedConnectorCloudError {
  const timedOut = read.timedOut ?? (error instanceof Error && error.name === 'TimeoutError');
  logManagedCloudRefusal({
    ...request,
    ...(read.status !== undefined ? { status: read.status } : {}),
    code: 'network_error',
    timedOut,
    ...failureNames(error),
  });
  return new ManagedConnectorCloudError('network_error', {
    method: request.method,
    path: request.path,
    timedOut,
    cause: error,
  });
}

/**
 * The error for a success status whose body could not be used: an answer that
 * made no sense, or one that was never fully read.
 *
 * @param error - What reading or parsing the body threw
 * @param response - The answer's headers
 * @param request - Which call it was
 * @param timedOut - Whether the time limit had run out
 */
export function managedCloudBodyError(
  error: unknown,
  response: Response,
  request: ManagedCloudRequest,
  timedOut?: boolean
): ManagedConnectorCloudError {
  if (error instanceof ZodError || error instanceof SyntaxError) {
    return unexpectedManagedCloudAnswer(error, response, request);
  }
  return managedCloudNetworkError(error, request, { status: response.status, timedOut });
}

/** The most of a refusal body read before giving up on it; a real one is tiny. */
export const MANAGED_ERROR_BODY_LIMIT_BYTES = 16 * 1024;

/**
 * Read at most {@link MANAGED_ERROR_BODY_LIMIT_BYTES} of a response body, then
 * let the rest go, so a proxy's multi-megabyte error page is never buffered.
 * A body cut off at the limit simply fails to parse as JSON.
 *
 * @internal Exported for tests.
 */
export async function readBoundedText(response: Response): Promise<string | undefined> {
  if (!response.body) return undefined;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < MANAGED_ERROR_BODY_LIMIT_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } catch {
    return undefined;
  } finally {
    reader.cancel().catch(() => undefined);
  }
  const bytes = new Uint8Array(Math.min(size, MANAGED_ERROR_BODY_LIMIT_BYTES));
  let offset = 0;
  for (const chunk of chunks) {
    const room = bytes.byteLength - offset;
    if (room <= 0) break;
    bytes.set(chunk.subarray(0, room), offset);
    offset += Math.min(chunk.byteLength, room);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Read the cloud's `{error, reason?}` refusal body. The exact shape is the
 * shared schema; anything past it is read field by field, so one oversize or
 * malformed field never costs the refusal its code. Both strings are capped.
 */
function readManagedErrorBody(text: string | undefined): {
  cloudCode?: string;
  reason?: string;
} {
  if (!text) return {};
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return {};
  }
  const parsed = ManagedConnectorErrorBodySchema.safeParse(json);
  if (parsed.success) return { cloudCode: parsed.data.error, reason: parsed.data.reason };
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return {};
  const body = json as { error?: unknown; reason?: unknown };
  return {
    cloudCode:
      typeof body.error === 'string' && body.error.length > 0
        ? body.error.slice(0, 100)
        : undefined,
    reason: typeof body.reason === 'string' ? body.reason.slice(0, 200) : undefined,
  };
}

/** Map a non-2xx cloud answer to its category, carrying the cloud's own code and reason. */
export async function throwManagedConnectorCloudError(
  response: Response,
  request: ManagedCloudRequest
): Promise<never> {
  const { cloudCode, reason } = readManagedErrorBody(await readBoundedText(response));
  const common = {
    status: response.status,
    cloudCode,
    reason,
    method: request.method,
    path: request.path.split('?')[0],
  };
  const code: ManagedConnectorCloudErrorCode =
    response.status === 401
      ? 'unauthorized'
      : response.status === 403
        ? cloudCode === 'permission_upgrade_required'
          ? 'permission_upgrade_required'
          : 'request_failed'
        : response.status === 404
          ? 'not_found'
          : response.status === 409
            ? 'conflict'
            : response.status >= 500
              ? 'unavailable'
              : 'request_failed';
  logManagedCloudRefusal({ kind: request.kind, code, ...common });
  throw new ManagedConnectorCloudError(code, common);
}
