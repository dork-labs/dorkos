/**
 * `relay.remove_dead_letters`: remove every dead letter from one sender for one reason, as
 * `GET /api/relay/dead-letters/aggregated` groups them, on `DELETE /api/relay/dead-letters`
 * (DOR-4978).
 *
 * ## Who may: the install's owner
 *
 * It deletes records nobody can get back, so it sits behind the account-owner bar
 * (`http.callerBar: 'account-owner'`, `refuseUnlessAccountOwner` on the real request, before the
 * body is read), in its own two sentences. The hand route asked nobody, so this is stricter than
 * it was: an agent, a key or a person who doesn't own this install is refused where it was let
 * through. There is no MCP tool.
 *
 * **From the network** (`network: 'handler-rules'`, no rule of its own): the owner signed in on
 * another device may still clear them, as the hand route let a network sign-in through
 * (`http/hand-routes/network-reach.baseline.json`).
 *
 * **Audit:** each removal leaves one row with the sender, the reason and how many it removed,
 * through the trail's writer boot hands over (`relayBusDeps.recordAudit`; Relay may not import it).
 *
 * While Relay is off the `relay` precheck answers the `/api` 404 first, as the unmounted route
 * did. The group travels in the `DELETE` body (`http.deleteBody`), as it always has, and a body
 * missing either field keeps the route's own sentence.
 *
 * @module services/relay/bus-doors/relay-dead-letter-removal
 */
import { z } from 'zod';
import type { AccountOwnerCopy } from '@dorkos/shared/capabilities';

import { defineCapability } from '../../core/capabilities/capability-definition.js';
import { relayBusDepsOf } from './relay-bus-deps.js';

/** What the bar says to a caller that is not the person who owns this install. */
const OWNER_ONLY = {
  personOnly: 'Only you can clear dead letters, from the DorkOS app.',
  ownerOnly: 'Only the owner of this DorkOS can clear dead letters.',
} as const satisfies AccountOwnerCopy;

/** `relay.remove_dead_letters`: clear one group of dead letters. */
export const removeDeadLettersCapability = defineCapability({
  id: 'relay.remove_dead_letters',
  title: 'Remove a group of dead letters',
  description:
    'Removes every dead letter from one sender for one reason, as ' +
    '`GET /api/relay/dead-letters/aggregated` groups them. Only the owner.',
  tier: 'act',
  area: null,
  areaNote: 'the owner’s own Relay records; no agent can call it',
  network: 'handler-rules',
  input: z.object({
    source: z.string().min(1).describe('The sender, as the groups name it.'),
    reason: z.string().min(1).describe('Why the messages were not delivered.'),
  }),
  output: z.object({ removed: z.number().int().describe('How many were removed.') }),
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/relay/dead-letters',
      deleteBody: true,
      precheck: 'relay',
      audience: 'person',
      callerBar: 'account-owner',
      accountOwnerCopy: OWNER_ONLY,
      inputRefusal: { detail: 'Send both `source` and `reason`.' },
    },
  },
  invoke: async (deps, { source, reason }) => {
    const { relayCore, recordAudit } = relayBusDepsOf(deps);
    const deadLetters = await relayCore.getDeadLetters();
    const toRemove = deadLetters.filter(
      (dl) => (dl.envelope?.from ?? 'unknown') === source && dl.reason === reason
    );
    for (const dl of toRemove) {
      await relayCore.removeDeadLetter(dl.endpointHash, dl.messageId);
    }
    recordAudit?.({
      action: 'relay.dead_letters_removed',
      operation: 'remove',
      target: { type: 'relay-dead-letters', id: source, name: reason },
      outcome: 'ok',
      summary: `Removed ${toRemove.length} dead letters`,
    });
    return { removed: toRemove.length };
  },
});
