/**
 * Applying a reviewed grant change to a connected app (`POST /api/connectors/reconciliation/revisions`),
 * as the capability the mount serves (DOR-4978, once a hand route).
 *
 * Behind the account-decision bar like the other owner doors (`owner-capabilities.ts`), with the
 * connector store's `503` first, no MCP surface and the hand route's codes and sentences.
 *
 * **Try, then hold** (`confirmFirst.tryFirst`, `core/capabilities/declarations/try-first.ts`). A
 * change that only takes access away is tried first as narrowing only; the service refuses it
 * inside its write when it would also settle the review, and the call is then held. Anything
 * that may give more is held before it runs. Either way the hold is the `front-door` confirm-first
 * hold the other grant writes use, bound to what the hand route bound, so the `428` and its
 * request code are unchanged; the confirm writes in full.
 *
 * @module services/connectors/reconciliation/apply-capability
 */
import {
  ConnectorReconciliationApplyRequestSchema,
  ConnectorReconciliationApplyResponseSchema,
} from '@dorkos/shared/connector-schemas';

import {
  defineCapability,
  HoldForConfirmation,
} from '../../core/capabilities/capability-definition.js';
import { onlyRemovesAccess } from './only-removes-access.js';
import { ReconciliationNeedsConfirmationError } from './reconciliation-error.js';
import {
  OWNER_BAR,
  PERSON_ONLY_NOTE,
  connectionOwnerDepsOf,
  ownerOf,
  heldTo,
  managementRefusal,
} from '../resources/owner-capabilities.js';

/** `connectors.apply_reconciliation`: apply a reviewed change to who may do what in an app. */
export const applyReconciliationCapability = defineCapability({
  id: 'connectors.apply_reconciliation',
  title: 'Apply a reviewed change to an app’s access',
  description:
    'Apply a reviewed change to which agents may do what in a connected app. Taking access away ' +
    'from those it names is immediate when it leaves the review as settled as it was; anything ' +
    'that may give more waits for the owner to confirm it’s them. Only the owner of this DorkOS.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: ConnectorReconciliationApplyRequestSchema,
  output: ConnectorReconciliationApplyResponseSchema,
  confirmFirst: {
    bar: 'front-door',
    kind: 'connection.grant',
    subject: 'connected apps',
    // Taking access away tries first; the service holds the rest of it (DOR-4355).
    when: (input) => !onlyRemovesAccess(input),
    tryFirst: true,
    sheet: (_deps, input) => ({
      target: input.previewId,
      reason: 'Change what your agents may do with this app.',
      bound: { op: 'apply-grants', ...input },
    }),
  },
  surfaces: {
    http: {
      method: 'post',
      path: '/api/connectors/reconciliation/revisions',
      stability: 'stable',
      ...OWNER_BAR,
    },
  },
  invoke: async (deps, input, context) => {
    let answer: unknown;
    try {
      answer = await connectionOwnerDepsOf(deps).reconciliation.apply(
        ownerOf(context),
        input,
        context.signal ?? new AbortController().signal,
        // A confirmed call writes in full; any other here only takes access away.
        { onlyNarrowing: !context.personConfirmedIt }
      );
    } catch (error) {
      if (!context.personConfirmedIt && error instanceof ReconciliationNeedsConfirmationError) {
        throw new HoldForConfirmation();
      }
      managementRefusal(deps, 'connectors.apply_reconciliation', error);
    }
    return heldTo(ConnectorReconciliationApplyResponseSchema, answer);
  },
});
