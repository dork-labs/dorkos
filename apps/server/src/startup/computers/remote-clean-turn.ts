/**
 * What a chat's earlier read marked ends when a clean turn starts on another
 * computer, as it does when one starts here (spec `space-computer-contract`
 * §5.3; step W17).
 *
 * Here, the turn seam ends the chat's read mark as the owner's own clean send
 * starts (`turn-levels.ts`, `owner-send.ts`). A turn on another computer never
 * passes that seam, so the home decides it from the start it sends, by the
 * same narrow rule, and ends the mark when that computer says the turn
 * started: no call of the turn is answered before then, and one whose start
 * never arrives ends nothing. Every other turn leaves the mark as it is.
 *
 * @module startup/computers/remote-clean-turn
 */
import { isChatClientId } from '@dorkos/shared/chat-client-id';
import { isExtensionClientId } from '@dorkos/shared/extension-id';
import { RELAY_CLIENT_PREFIX } from '@dorkos/shared/session-relay';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import { endReadMark } from '../../services/core/turn-power/live-outsider-turns.js';
import { getRunRecord } from '../../services/runs/index.js';
import { runMarksOf } from '../../services/runs/remote-runs/run-bounds.js';
import type { TurnRun } from '../../services/runs/run-store.js';
import { primaryOf } from '../../services/session/resolution/session-key-registry.js';
import { TURN_PORT_CLIENT_PREFIX } from '../../services/session/turn-port/client-id.js';
import { endChatMarks } from './remote-chat-marks.js';

/** How many sent starts are remembered, oldest dropped first: one dropped ends no mark. */
const MEMORY = 10_000;

/** The runs whose start, as last sent, is a person's own clean message or a clean room turn. */
const cleanStarts = new Set<string>();

/**
 * Whether a start is a person's own message typed in the chat, or a room's
 * turn, with nothing held or marked in it.
 *
 * @param request - The start.
 */
export function isCleanStart(request: TurnStartRequest): boolean {
  if (request.continuationHold || request.unattended || request.carriedMarks) return false;
  if (request.attempt > 1 || request.protectedWords || request.handoffCarry) return false;
  if (request.permissionCeiling !== undefined) return false;
  if (request.origin.kind === 'room') return !request.origin.externalAuthor;
  const window = request.chatBox?.window;
  return (
    request.origin.kind === 'interactive' &&
    request.launcher?.kind === 'person' &&
    window !== undefined &&
    !isChatClientId(window) &&
    !isExtensionClientId(window) &&
    !window.startsWith(RELAY_CLIENT_PREFIX) &&
    !window.startsWith(TURN_PORT_CLIENT_PREFIX)
  );
}

/**
 * Note a start on its way to another computer. The last send of a run decides.
 *
 * @param request - The start, as the home sends it.
 */
export function noteRemoteStart(request: TurnStartRequest): void {
  cleanStarts.delete(request.runId);
  if (!isCleanStart(request)) return;
  cleanStarts.add(request.runId);
  if (cleanStarts.size > MEMORY) cleanStarts.delete(cleanStarts.values().next().value!);
}

/**
 * A turn the home sent started on its computer: a clean one, whose row carries
 * no mark, ends what its chat's earlier read marked.
 *
 * @param run - The run.
 */
export function remoteTurnStarted(run: Pick<TurnRun, 'id' | 'sessionId'>): void {
  if (!cleanStarts.delete(run.id)) return;
  const store = getRunRecord()?.store;
  const marks = store && runMarksOf(store.frozen, run.id);
  if (!marks || marks.outsider || marks.teammate) return;
  endReadMark(primaryOf(run.sessionId));
  endChatMarks(run.id);
}
