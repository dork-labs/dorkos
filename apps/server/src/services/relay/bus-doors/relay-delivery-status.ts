/**
 * A message's delivery status, as the capability the mount serves on
 * `GET /api/relay/messages/{messageId}/status` (DOR-4978, once a hand route):
 * `relay.get_delivery_status`.
 *
 * ## Whose receipts a caller reads
 *
 * Where the session gate asks for a sign-in, a caller signed in as nobody gets the gate's own
 * `401` first (`http.signInFirst`). That is not a bar: the handler then answers only the receipts
 * of the account the gate proved, and the ones with no owner to the install's owner
 * (`relay.see_all_receipts`). Where the gate asked for none (`callerFacts: ['signInAsked']`), this
 * computer reads every receipt. A door that can't say whether a sign-in was asked for is refused.
 * A receipt the caller may not read is answered as one that does not exist.
 *
 * While Relay is not running, the `relay` precheck answers the `/api` 404 first.
 *
 * @module services/relay/bus-doors/relay-delivery-status
 */
import { z } from 'zod';
import { RelayReceiptUnavailableError } from '@dorkos/relay';
import { RelayDeliveryReceiptSchema, RelayMessageIdSchema } from '@dorkos/shared/relay-schemas';

import {
  CapabilityToolError,
  defineCapability,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { memberMay } from '../../core/member-checks/member-gate.js';
import { logger } from '../../../lib/logger.js';
import { refuseRelay, relayBusDepsOf, type RelayBusDeps } from './relay-bus-deps.js';

/** Whose receipts a read may answer, as the bus asks it. */
type ReceiptReader = Parameters<RelayBusDeps['relayCore']['getDeliveryReceipt']>[1];

/**
 * Whose receipts this caller reads. A caller the gate asked for a sign-in that proved no account
 * was refused before this (`http.signInFirst`), and is refused here again.
 *
 * @param context - The caller, as the server worked it out.
 */
function receiptReaderOf(context: CapabilityHandlerContext): ReceiptReader {
  const signInAsked = context.request?.callerFacts?.signInAsked;
  if (signInAsked === undefined) refuseRelay('NOT_ON_THIS_SURFACE');
  if (!signInAsked) return { loginEnabled: false };
  const { userId } = context;
  if (!userId) refuseRelay('NOT_ON_THIS_SURFACE');
  // The receipts with no owner are the Owner member's: their own id, or none.
  const installOwnerUserId = memberMay(context, 'relay.see_all_receipts') ? userId : null;
  return { loginEnabled: true, userId, installOwnerUserId };
}

/** `relay.get_delivery_status`: whether one message to an agent arrived. */
export const getDeliveryStatusCapability = defineCapability({
  id: 'relay.get_delivery_status',
  title: 'Read a delivery receipt',
  description:
    'Whether one message sent to an agent arrived. Delivered means the agent got it, not that ' +
    'its turn finished. With login on, only the account that sent it reads it; a receipt with no ' +
    'account belongs to the install’s owner. Receipts are kept seven days and never hold what ' +
    'the message said. Where a sign-in is asked for, a caller without one gets the login gate’s ' +
    '`401 AUTH_REQUIRED` before the id is checked. Sent `no-store`.',
  tier: 'observe',
  area: null,
  areaNote: 'the caller’s own delivery receipts; anyone else’s are answered as not there',
  input: z.object({ messageId: RelayMessageIdSchema }),
  output: RelayDeliveryReceiptSchema,
  httpErrors: {
    400: { description: '`invalid_request`: not a message id (checked after the sign-in).' },
    404: {
      description:
        '`not_found`: unknown, expired, untracked and other-owner receipts all answer this.',
    },
    503: { description: '`temporarily_unavailable`: delivery status can’t be read right now.' },
  },
  surfaces: {
    http: {
      method: 'get',
      path: '/api/relay/messages/{messageId}/status',
      precheck: 'relay',
      noStore: true,
      signInFirst: true,
      callerFacts: ['signInAsked'],
      inputRefusal: { detail: 'That isn’t a message id.' },
    },
  },
  invoke: async (deps, { messageId }, context) => {
    const { relayCore } = relayBusDepsOf(deps);
    const reader = receiptReaderOf(context);
    try {
      const receipt = relayCore.getDeliveryReceipt(messageId, reader);
      if (!receipt) refuseRelay('RELAY_NO_RECEIPT');
      return RelayDeliveryReceiptSchema.parse(receipt);
    } catch (error) {
      if (error instanceof CapabilityToolError) throw error;
      if (!(error instanceof RelayReceiptUnavailableError)) {
        logger.error('[relay] reading a delivery status failed', { error });
      }
      return refuseRelay('RELAY_RECEIPTS_UNAVAILABLE');
    }
  },
});
