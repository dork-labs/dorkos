/**
 * The `alias_level` mark's writer (spec `computer-side-starts-alone` §5.5,
 * step C13-5): a chat's level carried onto the id it goes by now, merged into
 * the stricter of the two, so a carried level only adds (security M5).
 *
 * The carry is the turn-power `carryTurnLevel`, handed in at boot: the lower
 * power and every mark of both ids, the chain origin merged stricter, and
 * nothing more. It copies no turn serial and carries no "seat born here", so
 * the new id never picks up a looser origin or another turn's hand-off.
 *
 * **From another computer the new id is decided from the space's own data, as
 * a re-key's is** (M3, `chat-rekey.ts`): the old id must be placed on that
 * computer, and the new one must be free of every space row and placed on no
 * computer, or be that computer's own alias. Until the space can place a chat
 * (W14), every such carry is refused. On a Mac every chat is this computer's,
 * so its own carry is applied as it comes.
 *
 * @module services/conversations/chat-origin/carried-level
 */
import type { Db } from '@dorkos/db';
import {
  destinationRefusal,
  placementRefusal,
  type ChatRekeyDeps,
  type ChatRekeySource,
} from './chat-rekey.js';

/**
 * A carried level the space refuses.
 *
 * @internal Exported for testing.
 */
export class CarriedLevelRefusedError extends Error {
  /**
   * Say why.
   *
   * @param why - The reason, as a sentence.
   */
  constructor(why: string) {
    super(why);
    this.name = 'CarriedLevelRefusedError';
  }
}

/**
 * Open the carried-level writer.
 *
 * @param db - The DorkOS database, read for the space's rows on the new id.
 * @param deps - The required launch reader and chat placement, as the re-key writer has them.
 * @param carry - `carryTurnLevel`: merges the old id's level, stricter, into the new one.
 * @returns Carries one level; throws {@link CarriedLevelRefusedError} to refuse it.
 */
export function createCarriedLevel(
  db: Db,
  deps: Pick<ChatRekeyDeps, 'requiredLaunchOf' | 'placements'>,
  carry: (fromChatId: string, toChatId: string) => void
): (fromChatId: string, toChatId: string, source: ChatRekeySource) => void {
  return (from, to, source) => {
    if (from === to) return;
    if (!source.local) {
      const why = db.transaction((tx) => {
        const required = deps.requiredLaunchOf(tx, from);
        const requiredTarget = deps.requiredLaunchOf(tx, to);
        // A new id another required launch holds is never this carry's, as for a re-key.
        if (requiredTarget && requiredTarget.id !== required?.id) {
          return 'The new id belongs to another required launch.';
        }
        const ownedAlias =
          required !== null &&
          requiredTarget?.id === required.id &&
          required.destinationSessionId === to;
        return (
          placementRefusal(deps.placements, from, to, ownedAlias) ??
          destinationRefusal(tx, from, to, required, ownedAlias)
        );
      });
      if (why) throw new CarriedLevelRefusedError(why);
    }
    carry(from, to);
  };
}
