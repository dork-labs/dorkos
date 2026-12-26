/**
 * What one reader is sent of what a card may offer (spec `fewer-asks` §8.4). An offer is a save the
 * person makes through the permission routes, so it goes only to a reader those routes would let make
 * it now, by the bars they check themselves (`routes/permissions.ts`, `front-door-step-up.ts`).
 *
 * @module routes/approval-ask-less
 */
import type { PendingApproval } from '@dorkos/shared/approval-schemas';
import type { RequestFacts } from '../http/request-facts.js';
import { frontDoorRefusal } from '../lib/caller-authority.js';
import { isFromNetwork } from '../services/core/auth/sessions/network-level.js';
import { frontDoorWriteAsksSheet } from './front-door-step-up.js';

/**
 * A card as this reader gets it: its offers whole; for a person on a device the saves refuse, only
 * that there are some to make at this computer; for anyone else, none.
 *
 * @param card - The card, built for a reader who may have its offers.
 * @param facts - The reading request's facts.
 */
export function withReaderAskLess(card: PendingApproval, facts: RequestFacts): PendingApproval {
  const { askLess, ...rest } = card;
  if (!askLess) return card;
  const refusal = isFromNetwork(facts) ? 'not-at-this-computer' : frontDoorRefusal(facts);
  if (refusal === undefined) {
    const sheet = frontDoorWriteAsksSheet() ? { sheetConfirms: true as const } : {};
    return { ...rest, askLess: { ...askLess, ...sheet } };
  }
  return refusal === 'not-at-this-computer'
    ? { ...rest, askLess: { offers: [], onlyAtThisComputer: true } }
    : rest;
}
