/**
 * What one reader is sent of what a card may offer (spec `fewer-asks` §8.4). An offer is a save the
 * person makes through the permission routes, so it goes only to a reader those routes would let make
 * it now, by the bars they check themselves (`routes/permissions.ts`, `routes/front-door-step-up.ts`),
 * read as the answers the mount worked out from the reading request.
 *
 * @module services/core/approvals/doors/reader-ask-less
 */
import type { PendingApproval } from '@dorkos/shared/approval-schemas';
import type { CapabilityRequestFacts } from '../../capabilities/context/request-facts.js';

/**
 * A card as this reader gets it: its offers whole; for a person on a device the saves refuse, only
 * that there are some to make at this computer; for anyone else, none.
 *
 * @param card - The card, built for a reader who may have its offers.
 * @param reader - The reading request's answers.
 * @param asksSheet - Whether a save there waits for the "Confirm it's you" sheet.
 */
export function withReaderAskLess(
  card: PendingApproval,
  reader: Pick<CapabilityRequestFacts, 'fromNetwork' | 'frontDoorOwner' | 'frontDoorElsewhere'>,
  asksSheet: boolean
): PendingApproval {
  const { askLess, ...rest } = card;
  if (!askLess) return card;
  if (reader.fromNetwork || reader.frontDoorElsewhere) {
    return { ...rest, askLess: { offers: [], onlyAtThisComputer: true } };
  }
  if (!reader.frontDoorOwner) return rest;
  const sheet = asksSheet ? { sheetConfirms: true as const } : {};
  return { ...rest, askLess: { ...askLess, ...sheet } };
}
