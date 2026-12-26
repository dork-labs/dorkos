/**
 * The account link, as the owner's door on `/api/telemetry-account-link` (DOR-5723).
 *
 * | Capability                   | Path                                |
 * | ---------------------------- | ----------------------------------- |
 * | `telemetry.account_link`     | `GET /api/telemetry-account-link`   |
 * | `telemetry.set_account_link` | `PUT /api/telemetry-account-link`   |
 *
 * It rides the destination doors' domain and bars (`sink/telemetry-doors.ts`):
 * person-only, the owner at this computer, no MCP surface and no permission
 * area. It is the only writer that can turn a stored "no"
 * (`telemetry.linkAnalyticsToAccount: false`) back into a yes: every general
 * config door refuses any value but `false` (`refuseDedicatedConfigPaths`).
 * Turning it on waits for "Confirm it's you" when an owner exists, like turning
 * dorkos.ai back on.
 *
 * The write only records the choice. Nothing is sent here: the tie happens at
 * the next account link, which reads the choice then. The kill switches still
 * win there (`resolveAccountLinkConsent`). Each change leaves one audit row the
 * owner reads: who, when, the old value and the new one.
 *
 * @module services/telemetry/account-link/account-link-capability
 */
import { z } from 'zod';
import {
  TelemetryAccountLinkInputSchema,
  TelemetryAccountLinkSchema,
} from '@dorkos/shared/telemetry-account-link';

import {
  defineCapability,
  sealHeldState,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import type { RecordAuditInput } from '../../record/audit/audit-trail.js';
import { DESTINATION_SENTENCES, destinationRefusal } from '../sink/destination-refusals.js';
import {
  PERSON_ONLY_NOTE,
  requireTelemetryFrontDoor,
  telemetryDoor,
} from '../sink/telemetry-doors.js';

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Reads and writes `telemetry.linkAnalyticsToAccount`, for the account-link door. */
    telemetryAccountLinkDeps?: TelemetryAccountLinkDeps;
  }
}

/** What the account-link door reads and writes. */
interface TelemetryAccountLinkDeps {
  /** The stored choice, or `undefined` when none is stored. */
  readonly read: () => boolean | undefined;
  /** Store the choice. Writes that one leaf and its settings line, nothing else. */
  readonly write: (on: boolean) => void;
  /**
   * Keep usage events from joining the account until the next link runs. Called before a yes is
   * stored, so a computer already linked starts joining only at its next link.
   */
  readonly holdUntilNextLink: () => Promise<void>;
  /** Records one audit event in the request's scope: the person who made the change, and when. */
  readonly audit: (input: RecordAuditInput) => void;
  /** Whether this computer is linked now and a held yes waits for its next link. */
  readonly waitingForLink: () => Promise<boolean>;
}

/** The setting this door writes. */
const ACCOUNT_LINK_PATH = 'telemetry.linkAnalyticsToAccount';

/** What the person bar's refusals say on this door. */
const ACCOUNT_LINK_PERSON_COPY = {
  code: 'person_only',
  subject: 'linking usage data to your account',
  agent:
    'Agents can’t change whether usage data links to your account. The owner sets it in Settings › Privacy & data.',
} as const;

/** The deps, or a wiring bug. */
function accountLinkDepsOf(deps: CapabilityDeps): TelemetryAccountLinkDeps {
  if (!deps.telemetryAccountLinkDeps) {
    throw new Error('Telemetry account-link capability invoked without its deps.');
  }
  return deps.telemetryAccountLinkDeps;
}

/** The stored choice a hold binds to, so a confirm runs only against the state it was asked in. */
function accountLinkState(deps: TelemetryAccountLinkDeps): string {
  return JSON.stringify({ linkAnalyticsToAccount: deps.read() ?? null });
}

/** What both doors answer: the stored choice, and whether a yes waits for the next link. */
async function accountLinkView(deps: TelemetryAccountLinkDeps) {
  const stored = deps.read();
  return {
    linkAnalyticsToAccount: stored ?? null,
    waitingForLink: stored !== false && (await deps.waitingForLink()),
  };
}

/** `telemetry.account_link`: the stored choice, for the Privacy & data row. */
const getAccountLinkCapability = defineCapability({
  id: 'telemetry.account_link',
  title: 'See whether usage data links to your account',
  description:
    "The stored choice on tying this computer's feature-usage events to its DorkOS account, " +
    'and whether a yes waits for the next link. Only the owner, at this computer.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({}),
  output: TelemetryAccountLinkSchema,
  surfaces: {
    http: telemetryDoor('get', '/api/telemetry-account-link', {
      personCopy: ACCOUNT_LINK_PERSON_COPY,
    }),
  },
  invoke: async (deps, _input, context) => {
    requireTelemetryFrontDoor(context);
    return accountLinkView(accountLinkDepsOf(deps));
  },
});

/** `telemetry.set_account_link`: whether the next account link also ties usage data. */
const setAccountLinkCapability = defineCapability({
  id: 'telemetry.set_account_link',
  title: 'Choose whether usage data links to your account',
  description:
    'Whether the next link of this computer to a DorkOS account also ties its feature-usage ' +
    'events to that account. Only records the choice; nothing is sent until the next link. ' +
    'Turning it on is held until the owner confirms it’s them. Only the owner, at this computer.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  confirmFirst: {
    bar: 'front-door',
    kind: 'telemetry-account-link.change',
    subject: 'linking usage data to your account',
    when: (input, deps) => input.on && accountLinkDepsOf(deps).read() !== true,
    sheet: (deps) => ({
      target: 'your DorkOS account',
      reason: 'Link usage data to your account the next time this computer links.',
      bound: { on: true },
      heldState: accountLinkState(accountLinkDepsOf(deps)),
    }),
  },
  input: TelemetryAccountLinkInputSchema,
  output: TelemetryAccountLinkSchema,
  surfaces: {
    http: telemetryDoor('put', '/api/telemetry-account-link', {
      personCopy: ACCOUNT_LINK_PERSON_COPY,
    }),
  },
  invoke: async (deps, input, context) => {
    requireTelemetryFrontDoor(context);
    const accountLink = accountLinkDepsOf(deps);
    // Turning it on runs only as the hold the owner confirmed, against the state it was asked in.
    if (
      input.on &&
      accountLink.read() !== true &&
      (context.heldState === undefined ||
        sealHeldState(accountLinkState(accountLink)) !== context.heldState)
    ) {
      throw destinationRefusal(
        'TELEMETRY_DESTINATION_CHANGED',
        DESTINATION_SENTENCES.settingChanged
      );
    }
    const before = accountLink.read();
    // A yes waits for the next link, even on a computer linked now. Held first, so
    // no event can go out between the write and the hold.
    if (input.on && before !== true) await accountLink.holdUntilNextLink();
    accountLink.write(input.on);
    if (before !== input.on) {
      accountLink.audit({
        action: 'telemetry.account-link',
        operation: 'modify',
        target: {
          type: 'config',
          id: ACCOUNT_LINK_PATH,
          name: 'Linking usage data to your account',
        },
        outcome: 'ok',
        visibility: 'admins',
        change: [{ field: ACCOUNT_LINK_PATH, before: before ?? null, after: input.on }],
        summary: input.on
          ? 'Usage data links to your account the next time this computer links'
          : 'Usage data no longer links to your account',
      });
    }
    return accountLinkView(accountLink);
  },
});

/** The account-link doors: the read and the write. */
export const accountLinkCapabilities = [
  getAccountLinkCapability,
  setAccountLinkCapability,
] as const;
