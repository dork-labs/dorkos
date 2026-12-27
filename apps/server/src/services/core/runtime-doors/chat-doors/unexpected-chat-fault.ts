/**
 * A fault no chat door expected, answered as the hand routes' chain answered it
 * (`middleware/error-handler.ts`): one fixed `500` sentence. The error's own text
 * can carry a path or a message, so the log gets the capability and the error's
 * class, never its words.
 *
 * @module services/core/runtime-doors/chat-doors/unexpected-chat-fault
 */
import { logger } from '../../../../lib/logger.js';
import { CapabilityToolError } from '../../capabilities/capability-definition.js';

/** The tool code a door throws for a fault it did not expect. */
const CODE = 'CHAT_DOOR_FAILED';

/** What the chain said for any fault, word for word. */
const SENTENCE = 'DorkOS hit an error. It’s in the server log.';

/** The `httpErrors` a door that uses {@link orUnexpectedFault} declares. */
export const UNEXPECTED_FAULT_ERRORS = {
  500: {
    description: '`internal_error`: something failed that DorkOS did not expect.',
    says: { [CODE]: { code: 'internal_error', detail: SENTENCE } },
  },
} as const;

/**
 * Run a chat door's work; anything it throws but its own refusal becomes the
 * fixed `500`.
 *
 * @param capabilityId - The door, for the log.
 * @param work - What it does.
 */
export async function orUnexpectedFault<T>(
  capabilityId: string,
  work: () => Promise<T>
): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof CapabilityToolError) throw err;
    logger.error('[capabilities] chat door failed', {
      id: capabilityId,
      error: err instanceof Error ? err.constructor.name : typeof err,
      code: CODE,
    });
    throw new CapabilityToolError({ code: CODE, error: SENTENCE });
  }
}
