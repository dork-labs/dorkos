/**
 * What a connection request leaves behind when it fails for no known reason: one log line with
 * the request and the error's class. The error itself goes no further, since a connected
 * service's error can hold other people's words, its `code` and `cause` included.
 *
 * @module services/connectors/unknown-failure
 */
import { z } from 'zod';

import { logger } from '../../lib/logger.js';
import {
  CapabilityToolError,
  HoldForConfirmation,
} from '../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../core/capabilities/registry.js';
import { CapabilityGateRefusal } from '../core/capabilities/tier-enforcement.js';

/** The one sentence an unknown failure is passed on as. */
export const CONNECTION_FAILED = 'A connection service failed.';

/** What the caller asked for: a capability's id, or a hand route's method and pattern. */
type FailedRequest = { readonly id: string } | { readonly method: string; readonly route: string };

/** What a door throws on purpose; the mount answers each in its own way. */
const DELIBERATE = [z.ZodError, CapabilityToolError, CapabilityGateRefusal, HoldForConfirmation];

/**
 * An error's class name, the one thing about it a log may hold.
 *
 * @param error - What was thrown.
 */
export function errorClass(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

/**
 * Log a failure of no known kind: the request and the error's class only.
 *
 * @param request - The request that failed.
 * @param error - What was thrown.
 */
export function logUnknownFailure(request: FailedRequest, error: unknown): void {
  logger.error('[Connectors] Connection request failed', {
    ...request,
    error: errorClass(error),
  });
}

/**
 * Throw on what a door throws on purpose; log anything else ({@link logUnknownFailure}) and
 * throw a fixed sentence in its place, which the mount answers as the same `500`.
 *
 * @param id - The door's capability id.
 * @param error - What the door caught.
 */
export function throwUnknownFailure(id: string, error: unknown): never {
  if (DELIBERATE.some((type) => error instanceof type)) throw error;
  logUnknownFailure({ id }, error);
  throw new Error(CONNECTION_FAILED);
}

/**
 * Run a door's work, with what it throws going through {@link throwUnknownFailure}.
 *
 * @param id - The door's capability id.
 * @param run - The work.
 */
export async function orUnknownFailure<T>(id: string, run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throwUnknownFailure(id, error);
  }
}

/**
 * {@link orUnknownFailure} for an agent's tool that also answers HTTP: a call through the mount
 * (`context.request`) fails with the fixed sentence, and the tool's own answer stays its own.
 *
 * @param id - The capability id.
 * @param context - The handler's context.
 * @param run - The work.
 */
export async function orUnknownHttpFailure<T>(
  id: string,
  context: Pick<CapabilityHandlerContext, 'request'>,
  run: () => T | Promise<T>
): Promise<T> {
  return context.request ? orUnknownFailure(id, run) : run();
}
