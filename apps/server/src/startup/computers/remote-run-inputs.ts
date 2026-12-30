/**
 * What a run for another computer is held to, read from its start on the home:
 * its bound, its marks, and whether the home refuses it.
 *
 * @module startup/computers/remote-run-inputs
 */
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import type { RemoteRunInputs } from '../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import { withBoundNow } from '../../services/core/turn-power/carry-on-ceiling.js';
import { teammateTurnRefusal } from '../../services/core/turn-power/teammate-mark.js';
import { hasMarks, marksForTurn } from '../../services/core/turn-power/turn-marks.js';
import { turnTrustOf } from '../../services/session/turn-port/intents/command-intent-launch.js';

/**
 * What a remote run's rules are built from, from its start. Its marks are
 * merged as a Mac's turn merges them (`turnTrustOf`, then `marksForTurn`): the
 * bound's own, the marks it carries, and its origin's, so a turn marked by
 * what started it is signed marked.
 *
 * @param request - The start, which names its agent.
 * @param computerId - The computer it goes to.
 * @internal Exported for testing.
 */
export function remoteRunInputsOf(request: TurnStartRequest, computerId: string): RemoteRunInputs {
  const marks = marksForTurn({
    ...turnTrustOf(request),
    ...(request.continuationHold ? { continuationHold: true as const } : {}),
  });
  // A schedule's or a chat connection's own level, as a Mac's send names it.
  const sendMode = request.task?.permissionMode ?? request.relay?.permissionMode;
  return {
    computerId,
    sessionId: request.sessionId,
    agentId: request.agentId!,
    ...(request.permissionCeiling ? { permissionCeiling: request.permissionCeiling } : {}),
    ...(sendMode ? { sendMode } : {}),
    ...(hasMarks(marks) ? { marks } : {}),
    ...(request.unattended ? { unattended: true } : {}),
  };
}

/**
 * A start as this home sends it: a turn that carries its chat on takes the chat's bound as it is
 * now, here, where the chat's record is. The other computer has none to read, so `continues`
 * never crosses.
 *
 * @param request - The start.
 * @internal Exported for testing.
 */
export function boundAtHome(request: TurnStartRequest): TurnStartRequest {
  const { continues: _read, ...sent } = withBoundNow(request.sessionId, request);
  return sent as TurnStartRequest;
}

/**
 * Why the home refuses a start for another computer: a space a teammate in its
 * chain wrote in is at its monthly limit. Read from the marks the run would be
 * signed with, as the turn seam reads a Mac's own turn.
 *
 * @param request - The start.
 * @returns The words its caller is told, or `null` when it may go.
 */
export function remoteRefusalOf(request: TurnStartRequest): string | null {
  const { marks } = remoteRunInputsOf(boundAtHome(request), '');
  return marks?.teammate === undefined ? null : teammateTurnRefusal(marks.teammate);
}
