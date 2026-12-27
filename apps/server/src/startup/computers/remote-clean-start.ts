/**
 * What counts as a clean start of a turn on another computer (step W17): the one
 * test, for what it ends (`remote-clean-turn.ts`) and for what every other start
 * takes from its chat (`remote-chat-marks.ts`).
 *
 * @module startup/computers/remote-clean-start
 */
import { isChatClientId } from '@dorkos/shared/chat-client-id';
import { isExtensionClientId } from '@dorkos/shared/extension-id';
import { RELAY_CLIENT_PREFIX } from '@dorkos/shared/session-relay';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import { TURN_PORT_CLIENT_PREFIX } from '../../services/session/turn-port/client-id.js';

/**
 * Whether a start is a person's own message typed in the chat, or a room's
 * turn, with nothing held or marked in it. One that carries its chat on never
 * is, whatever it carries on: read it before `boundAtHome` takes `continues` off.
 *
 * @param request - The start, as the home was asked for it.
 */
export function isCleanStart(request: TurnStartRequest): boolean {
  if (request.continues || request.continuationHold || request.unattended || request.carriedMarks)
    return false;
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
