/**
 * The port with every unexpected error kept inside: a refusal passes on with
 * its sentence, which is written for the caller, and anything else is logged
 * and answered with one fixed sentence. A2A callers are other people's
 * programs, and the A2A SDK writes an error's own message on the wire.
 *
 * @module a2a-gateway/guarded-port
 */
import type { Logger } from '@dorkos/shared/logger';
import { A2aRefusal, type A2aSendPort } from './types.js';

/** What a caller reads for an error nobody wrote a sentence for. */
export const UNEXPECTED_ERROR = 'DorkOS could not answer that. Try again later.';

/**
 * Wrap a port so only refusals leave it with their own words.
 *
 * @param port - The host's port for one request.
 * @param logger - Where the real error goes.
 */
export function guardedPort(port: A2aSendPort, logger: Pick<Logger, 'error'>): A2aSendPort {
  const refusal = (error: unknown): A2aRefusal => {
    if (error instanceof A2aRefusal) return error;
    logger.error('[a2a] a call failed unexpectedly', error);
    return new A2aRefusal('refused', UNEXPECTED_ERROR);
  };
  const guard = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (error) {
      throw refusal(error);
    }
  };
  return {
    agents: () => {
      try {
        return port.agents();
      } catch (error) {
        throw refusal(error);
      }
    },
    send: (input) => guard(() => port.send(input)),
    read: (runId) => guard(() => port.read(runId)),
    halt: (runId) => guard(() => port.halt(runId)),
    async *stream(runId, signal) {
      try {
        yield* port.stream(runId, signal);
      } catch (error) {
        throw refusal(error);
      }
    },
  };
}
