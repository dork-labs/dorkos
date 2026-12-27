/**
 * The two spending writes, served by the capability mount (DOR-4978) with the answers their hand
 * routes gave: `connectors.set_spending_limit` on `PUT /api/connectors/spending/limit` and
 * `connectors.set_spending_price` on `PUT /api/connectors/spending/prices/{toolkit}` (DOR-4204
 * PR 2, spec 1.0 §2 and §3).
 *
 * **Only the install's owner** (`http.callerBar: 'account-owner'`): the bar the hand routes ran
 * (`refuseUnlessAccountOwner`), in their two sentences, before the input is read, on the REST
 * path and on `/invoke` alike. Below the mount a call has no pass and is refused. No MCP tool.
 *
 * **"Confirm it's you" for a change that lets more money leave without a card** (spec §2.2,
 * `http.stepUp: { kind: 'hold' }`): the mount hands the statement built here to
 * `holdForStepUp`, the helper the hand routes called, so the `428`, the held statement and the
 * audit rows are theirs. A change that narrows goes straight through. The confirming request
 * runs the owner bar afresh, and the write re-reads the stored amount, as before.
 *
 * **Their own `400`s** (`http.inputRefusal`, and declared sentences for the amount checks): a
 * body the schema refuses, an amount out of range, an app name that is not one.
 *
 * @module services/connectors/spending/spending-write-capabilities
 */
import { z } from 'zod';
import {
  SetSpendingLimitBodySchema,
  SetSpendingPriceBodySchema,
  SpendingSummarySchema,
  type SpendingSummary,
} from '@dorkos/shared/connector-spending';
import type { HttpSurface } from '@dorkos/shared/capabilities';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDefinition,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHttpError } from '../../core/capabilities/declarations/refusal-sentences.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/index.js';
import { orUnknownFailure } from '../unknown-failure.js';
import { connectorSpending, type ConnectorSpendingPort } from './spending-port.js';
import { SPENDING_LIMIT_MAX_MICRO, SPENDING_MIN_MICRO } from './spending-store.js';
import { limitMoney, money } from './spend-copy.js';
import { spendingSummary } from './spending-summary.js';

/** What a person may not do here: change how much money leaves without a card. */
const AREA_NOTE = 'the owner’s own spending; agents never change it';

/** The owner bar and its words, as the hand routes worded them. */
const SPENDING_BAR = {
  audience: 'person',
  callerBar: 'account-owner',
  accountOwnerCopy: {
    personOnly: 'Only a person can change spending, in the DorkOS app.',
    ownerOnly: 'Only the owner of this DorkOS can change spending.',
  },
  precheck: 'connector-store',
  stepUp: { kind: 'hold' },
} as const satisfies Partial<HttpSurface>;

/** An app's name, as the price path names it: lower-cased, then checked. */
const TOOLKIT = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** The amount checks' own sentences (spec §2.3). */
const TOO_SMALL = 'Enter at least $0.01, or leave it empty.';
const TOO_LARGE = `Enter ${limitMoney(SPENDING_LIMIT_MAX_MICRO)} or less.`;

/** The `400`s a spending write documents. */
const AMOUNT_ERRORS: Record<400, CapabilityHttpError> = {
  400: {
    description:
      'The body, the amount or the app name is not one this accepts (`invalid_request`).',
    says: {
      AMOUNT_TOO_SMALL: { code: 'invalid_request', detail: TOO_SMALL },
      AMOUNT_TOO_LARGE: { code: 'invalid_request', detail: TOO_LARGE },
    },
  },
};

/** The spending port, or the refusal while boot has not wired it. */
function port(): ConnectorSpendingPort {
  const wired = connectorSpending();
  if (!wired)
    throw new CapabilityToolError({ code: 'TEMPORARILY_UNAVAILABLE', error: 'not ready' });
  return wired;
}

/** A body amount in micro-units, `null` to clear it; refused when out of range. */
function amountOf(raw: string | null): number | null {
  if (raw === null) return null;
  const micro = Number(raw);
  if (micro < SPENDING_MIN_MICRO) {
    throw new CapabilityToolError({ code: 'AMOUNT_TOO_SMALL', error: TOO_SMALL });
  }
  if (micro > SPENDING_LIMIT_MAX_MICRO) {
    throw new CapabilityToolError({ code: 'AMOUNT_TOO_LARGE', error: TOO_LARGE });
  }
  return micro;
}

/** One Activity line for a person's change to spending (spec §9). */
function record(spending: ConnectorSpendingPort, summary: string, eventType: string): void {
  if (!spending.personActor) return;
  void spending.activity?.emit({
    ...spending.personActor,
    category: 'config',
    eventType,
    resourceType: 'spending',
    summary,
  });
}

/** What a confirmed change adds to its Activity line. */
function confirmedNote(context: CapabilityHandlerContext | undefined): string {
  return context?.personConfirmedIt ? ' · confirmed with password' : '';
}

/** `connectors.set_spending_limit`: set, raise, lower or clear the monthly limit. */
const setSpendingLimitCapability = defineCapability({
  id: 'connectors.set_spending_limit',
  title: 'Set the monthly spend limit',
  description:
    'Sets the monthly limit on what agents may spend in connected apps without asking, in ' +
    'micro-units as an integer string, or `null` to ask every time. A raise waits for the ' +
    'owner to confirm it’s them (`428`); a lower limit applies at once. Answers with the ' +
    'spending summary. Only the owner of this DorkOS, in the DorkOS app.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: SetSpendingLimitBodySchema,
  output: SpendingSummarySchema,
  surfaces: {
    http: {
      method: 'put',
      path: '/api/connectors/spending/limit',
      stability: 'stable',
      ...SPENDING_BAR,
      inputRefusal: { detail: 'Enter an amount, like 40.' },
    },
  },
  httpErrors: AMOUNT_ERRORS,
  stepUpHold: {
    action: 'spending.raise',
    // From "Ask every time" to a limit, or higher: more money may now leave with no card.
    when: ({ limit }) =>
      orUnknownFailure('connectors.set_spending_limit', () => {
        const current = port().store.limit();
        return limit !== null && (current === null || Number(limit) > current);
      }),
    statement: (_deps, { limit }) => {
      const next = amountOf(limit) as number;
      return {
        target: 'monthly spending limit',
        input: { limitMicro: next },
        reason: `Let agents spend up to ${limitMoney(next)} a month without asking.`,
      };
    },
  },
  invoke: async (_deps, { limit }, context): Promise<SpendingSummary> =>
    orUnknownFailure('connectors.set_spending_limit', () => {
      const spending = port();
      const next = amountOf(limit);
      // Re-read: the limit may have moved while "Confirm it's you" was open.
      const before = spending.store.limit();
      if (next !== before) {
        spending.store.setLimit(next);
        record(
          spending,
          next === null
            ? 'Set spending to ask every time'
            : `${before !== null && next < before ? 'Lowered' : 'Raised'} the monthly limit to ${limitMoney(next)}${confirmedNote(context)}`,
          'spending.limit_changed'
        );
      }
      return spendingSummary(spending.store, new Date());
    }),
});

/** `connectors.set_spending_price`: set or clear one app's price per run. */
const setSpendingPriceCapability = defineCapability({
  id: 'connectors.set_spending_price',
  title: 'Set an app’s price per run',
  description:
    'Sets what one run in a connected app counts as against the monthly limit, in ' +
    'micro-units as an integer string, or `null` to clear it. A first or lower price lets ' +
    'more runs through quietly, so it waits for the owner to confirm it’s them (`428`); a ' +
    'higher one applies at once. Answers with the spending summary. Only the owner of this ' +
    'DorkOS, in the DorkOS app.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  // The app first, so a bad name is what a request with two mistakes hears, as before.
  input: z
    .object({
      toolkit: z.string().toLowerCase().regex(TOOLKIT).describe('The app, by its toolkit name.'),
      price: SetSpendingPriceBodySchema.shape.price,
    })
    .strict(),
  output: SpendingSummarySchema,
  surfaces: {
    http: {
      method: 'put',
      path: '/api/connectors/spending/prices/{toolkit}',
      stability: 'stable',
      ...SPENDING_BAR,
      inputRefusal: { detail: 'Enter an amount, like 0.30.', fields: { toolkit: 'No such app.' } },
    },
  },
  httpErrors: AMOUNT_ERRORS,
  stepUpHold: {
    action: 'spending.price',
    // A first price, or a lower one, lets more runs through quietly: a raise in disguise.
    when: ({ toolkit, price }) =>
      orUnknownFailure('connectors.set_spending_price', () => {
        const current = port().store.price(toolkit);
        return price !== null && (current === null || Number(price) < current);
      }),
    statement: (_deps, { toolkit, price }) => {
      const next = amountOf(price) as number;
      return {
        target: `price per run for ${toolkit}`,
        input: { toolkit, priceMicro: next },
        reason: `Count each ${toolkit} run as about ${money(next)}.`,
      };
    },
  },
  invoke: async (_deps, { toolkit, price }, context): Promise<SpendingSummary> =>
    orUnknownFailure('connectors.set_spending_price', () => {
      const spending = port();
      const next = amountOf(price);
      if (next !== spending.store.price(toolkit)) {
        spending.store.setPrice(toolkit, next);
        record(
          spending,
          next === null
            ? `Cleared ${toolkit}'s price per run`
            : `Set ${toolkit}'s price to about ${money(next)} a run${confirmedNote(context)}`,
          'spending.price_set'
        );
      }
      return spendingSummary(spending.store, new Date());
    }),
});

/** The spending writes, composed with the spending read in its domain. */
export const spendingWriteCapabilities: readonly CapabilityDefinition[] = [
  setSpendingLimitCapability,
  setSpendingPriceCapability,
];
