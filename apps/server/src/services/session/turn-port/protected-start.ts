/**
 * A protected source's start at the computer face (spec `turns-survive-restarts`
 * §4.7, T11b, DOR-5500): what its launch carries, and the one new rule at the
 * door, the binding.
 *
 * @module services/session/turn-port/protected-start
 */
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import { logger } from '../../../lib/logger.js';
import type { ProtectedTurnOpts } from '../launch/protected-launch.js';
import { protectedLine } from './protected-line.js';

/**
 * Whether a protected start's chat is bound to a runtime other than the one
 * its source was accepted for (`runtime_mismatch`). A chat with no binding yet
 * is not; neither is a start that names no runtime. Only protected starts are
 * checked: it is the check the claim made with the dispatcher's own values.
 *
 * @param request - The start.
 * @param boundRuntimeOf - The chat's bound runtime, when the computer face was given the reader.
 */
export function protectedRuntimeMoved(
  request: Pick<TurnStartRequest, 'protectedWords' | 'runtime' | 'sessionId'>,
  boundRuntimeOf: ((sessionId: string) => string | undefined) | undefined
): boolean {
  if (!request.protectedWords || request.runtime === undefined || !boundRuntimeOf) return false;
  try {
    const bound = boundRuntimeOf(request.sessionId);
    return bound !== undefined && bound !== request.runtime;
  } catch (err) {
    // No session store (a bare test host): nothing is bound.
    logger.debug("[turn-port] could not read a protected start's binding", {
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * What a protected start's launch carries: its claim's carry and a page's
 * events, and the line.
 *
 * @param request - The start, `protectedWords: true`.
 */
export function protectedTurnOf(
  request: Pick<TurnStartRequest, 'handoffCarry' | 'docEvents' | 'runId'>
): ProtectedTurnOpts {
  return {
    ...(request.handoffCarry ? { handoffCarry: request.handoffCarry } : {}),
    ...(request.docEvents ? { docEvents: request.docEvents } : {}),
    ...protectedLine(request.runId),
  };
}
