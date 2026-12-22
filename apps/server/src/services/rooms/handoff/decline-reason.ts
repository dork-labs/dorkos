import type { Room } from '@dorkos/shared/room-schemas';
import type { AsideResult } from '../room-trigger/aside.js';
import type { RoomHandoff } from './handoff-presentation.js';
import { recordSeatMarkDecline } from './seat-stand-in.js';

/** The reason a room chat declined because its turn read words from outside the team. */
const OUTSIDE_WORDS_REASON = 'it read words from outside your team. Its chat says why.';

/**
 * The reason a room chat in a team-only room declined with outside words in its turn: its own
 * choice, not the mark's (spec `fewer-asks` §8.1), and its reply still never quoted.
 */
const CHOSE_NOT_TO_POST = 'it chose not to post. Its chat says why.';

/** Fixed wording for every decline except one the seat explained in its own words. */
function fixedReason(
  room: Room | null,
  result: AsideResult | null,
  teamOnly: boolean
): string | undefined {
  if (room === null || room.archived) return 'the room is archived.';
  if (result?.why === 'deadline') return 'it waited too long to start. Send the post again.';
  if (result?.failure?.refusal !== undefined) {
    if (result.failure.refusal === 'pending-interaction') {
      return 'it needs an answer in its chat. Open the chat to continue.';
    }
    return "it couldn't start. Open its chat to see what's wrong.";
  }
  if (result?.outcome === 'failed') {
    return 'the chat stopped. Open it to continue.';
  }
  // No try ran to the end: the hand-off failed before its turn did (logged by the caller).
  if (result === null) return "it couldn't take a turn there.";
  if (result.outcome === 'busy') return 'it stayed busy for an hour.';
  if (result.outcome === 'halted') return 'somebody stopped it.';
  if (result.why === 'budget') return 'the room is out of automatic turns for now.';
  if (result.outcome === 'refused') return "it couldn't take a turn there.";
  if (result.replyOutsider) return teamOnly ? CHOSE_NOT_TO_POST : OUTSIDE_WORDS_REASON;
  if (!result.text?.trim()) return "it didn't say why. Ask in the room.";
  return undefined;
}

/**
 * Shared copy never forwards raw failure diagnostics, paths or account details. A decline the
 * mark caused is recorded once here, where every decline's reason is decided (spec §5.3). In a
 * team-only room the mark causes none (spec `fewer-asks` §8.1), so none is recorded.
 *
 * @param room - The room, or `null` when it is gone.
 * @param result - The room chat's try, or `null` when none ran to the end.
 * @param handoff - The hand-off declined, to record a decline the mark caused.
 * @param teamOnly - Whether everyone in the room is the team, read now.
 */
export function declineReason(
  room: Room | null,
  result: AsideResult | null,
  handoff?: RoomHandoff,
  teamOnly = false
): string {
  const fixed = fixedReason(room, result, teamOnly);
  if (fixed === OUTSIDE_WORDS_REASON && handoff) recordSeatMarkDecline(handoff);
  if (fixed !== undefined) return fixed;
  const said = result!.text!.trim();
  const max = 280;
  return said.length > max ? `${said.slice(0, max - 1).trimEnd()}…` : said;
}

/**
 * The reason a private notice carries into the drafting chat. That chat wakes with its own
 * marks, not the seat's, so the seat's own reply never rides along: the status has it.
 *
 * @param room - The room, or `null` when it is gone.
 * @param result - The room chat's try, or `null` when none ran to the end.
 * @param teamOnly - Whether everyone in the room is the team, read now.
 */
export function noticeReason(
  room: Room | null,
  result: AsideResult | null,
  teamOnly = false
): string {
  return (
    fixedReason(room, result, teamOnly) ??
    'it chose not to post. Its hand-off status has its reply.'
  );
}
