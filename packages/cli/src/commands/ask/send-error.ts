/**
 * How `dorkos ask` and `dorkos run` print a failed call. A call that carried an
 * agent's token and was refused for it says so: the server's own sentence tells
 * a program to make an API key, or names no cause, and neither helps an agent.
 * The call is never made again without the token.
 *
 * @module commands/ask/send-error
 */
import { ApiError, agentTokenUse } from '../../lib/api-client.js';
import { printError } from '../../lib/operator-output.js';
import { printErrorLine } from '../../lib/plain-text.js';

/**
 * Refuse, before any call, to speak for an agent without its token: another
 * server gets no token, so the call would go out as a saved key or as nobody.
 *
 * @returns Whether it refused, having said why on stderr.
 */
export function refuseWithheldToken(): boolean {
  if (agentTokenUse() !== 'withheld') return false;
  console.error(
    "Error: This agent's token (DORKOS_AGENT_TOKEN) belongs to another DorkOS server, " +
      'not the one DORKOS_PORT names. Nothing was sent. Unset DORKOS_PORT to use its own server.'
  );
  return true;
}

/**
 * Print a failed call to stderr as one `Error:` line.
 *
 * @param err - What the call threw.
 */
export function printSendError(err: unknown): void {
  if (err instanceof ApiError && err.status === 403 && agentTokenUse() === 'sent') {
    // A token the server does not know, one whose agent is gone, or on a run's stream an expired one.
    if (err.code === 'caller_unidentified') {
      console.error(
        "Error: DorkOS did not accept this agent's token (DORKOS_AGENT_TOKEN). " +
          'It may be wrong or expired, or its agent may be gone.'
      );
      return;
    }
    // An expired or revoked token is a block no person can approve; the server names no cause.
    if (err.code === 'forbidden' && err.body.approvable === false) {
      printErrorLine(
        `Error: ${err.message} This agent's token (DORKOS_AGENT_TOKEN) may have expired or been turned off.`
      );
      return;
    }
  }
  printError(err);
}
