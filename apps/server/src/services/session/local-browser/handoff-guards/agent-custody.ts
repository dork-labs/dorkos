import type { LocalBrowserHandoff } from '@dorkos/shared/local-browser';
import { logger } from '../../../../lib/logger.js';
import { LocalBrowserError } from '../errors.js';

/** Agent calls wait while the person answers this chat’s handoff. */
export function refuseAgentDuringHandoff(
  handoff: LocalBrowserHandoff | null,
  preparing: boolean,
  sessionId: string
): void {
  if (!preparing && handoff?.outcome !== null) return;
  logger.info('[Browser] Refused an agent call during a handoff', {
    handoffId: handoff?.id,
    sessionId,
  });
  throw new LocalBrowserError(
    'handed_to_person',
    'A person has the browser. Wait until they hand it back.'
  );
}

/**
 * Refuse agent work while a person took the browser from its chat (DOR-4428).
 *
 * @param takenFrom - The chat the person took the browser from, or null.
 */
export function refuseTaken(takenFrom: string | null): void {
  if (takenFrom !== null)
    throw new LocalBrowserError(
      'taken_by_person',
      'A person took the browser. Wait until they hand it back.'
    );
}

/**
 * Refuse a person's browser change while an agent's handoff waits on them.
 *
 * @param handoff - The current handoff record, if any.
 */
export function refuseDuringHandoff(handoff: LocalBrowserHandoff | undefined | null): void {
  if (handoff?.outcome === null)
    throw new LocalBrowserError(
      'handoff_open',
      'An agent is waiting on you in this browser. Answer its card first.'
    );
}
