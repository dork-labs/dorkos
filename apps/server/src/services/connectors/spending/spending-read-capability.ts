/**
 * `connectors.get_spending`: the monthly spend limit, each app's price per run
 * and what agents spent this month, served by the capability mount on
 * `GET /api/connectors/spending` (DOR-4978).
 *
 * The money settings are the owner's (Security t2d R13), so this read is
 * behind the account-decision bar like the other owner doors
 * (`resources/owner-capabilities.ts`): only the owner, in the DorkOS app.
 * That is a deliberate tightening: the hand route answered any caller that
 * passed the session gate, an agent and an API key included. The connector
 * store's `503` still answers first, as the group's migration gate did.
 *
 * @module services/connectors/spending/spending-read-capability
 */
import { z } from 'zod';
import { SpendingSummarySchema } from '@dorkos/shared/connector-spending';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { OWNER_BAR, PERSON_ONLY_NOTE } from '../resources/owner-capabilities.js';
import { orUnknownFailure } from '../unknown-failure.js';
import { connectorSpending } from './spending-port.js';
import { spendingSummary } from './spending-summary.js';
import { spendingWriteCapabilities } from './spending-write-capabilities.js';

/** `connectors.get_spending`: what the Spending block reads. */
const getSpendingCapability = defineCapability({
  id: 'connectors.get_spending',
  title: 'Read the monthly spend limit',
  description:
    'The monthly limit on what agents may spend in connected apps without asking, each app’s ' +
    'price per run, and what was spent this month and where. Amounts are micro-unit integer ' +
    'strings. Only the owner of this DorkOS, in the DorkOS app.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({}),
  output: SpendingSummarySchema,
  surfaces: {
    http: { method: 'get', path: '/api/connectors/spending', stability: 'stable', ...OWNER_BAR },
  },
  invoke: async () => {
    const port = connectorSpending();
    // Only before boot has wired the connected apps, which wires spending with them.
    if (!port) {
      throw new CapabilityToolError({ code: 'TEMPORARILY_UNAVAILABLE', error: 'not ready' });
    }
    return orUnknownFailure('connectors.get_spending', () =>
      spendingSummary(port.store, new Date())
    );
  },
});

/** The spending read and its two writes (`spending-write-capabilities.ts`), in their own domain. */
export const spendingDomain: CapabilityDomain = {
  name: 'connectors',
  capabilities: [getSpendingCapability, ...spendingWriteCapabilities],
};
