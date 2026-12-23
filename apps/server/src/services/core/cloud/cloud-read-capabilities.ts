/**
 * The DorkOS account's reads as capabilities the mount serves, on the paths
 * the app always used (ADR 261123-170830, DOR-4978):
 *
 * | Capability                    | Path                                       |
 * | ----------------------------- | ------------------------------------------ |
 * | `cloud.link_summary`          | `GET /api/cloud/status`                    |
 * | `cloud.plan`                  | `GET /api/cloud/plan`                      |
 * | `cloud.usage`                 | `GET /api/cloud/usage`                     |
 * | `cloud.nudge`                 | `GET /api/cloud/nudge`                     |
 * | `cloud.offers`                | `GET /api/cloud/offers`                    |
 * | `cloud.check_community_name`  | `GET /api/cloud/communities/name-check`    |
 * | `cloud.list_orgs`             | `GET /api/cloud/orgs`                      |
 * | `cloud.list_org_seats`        | `GET /api/cloud/orgs/{orgId}/seats`        |
 * | `cloud.list_org_members`      | `GET /api/cloud/orgs/{orgId}/members`      |
 *
 * ## Who may read them: the hand routes' readers
 *
 * The hand routes asked nobody who was calling: they carry no credential and
 * change nothing. So none of these is person-only, an agent reads them as it
 * could before (now also through `dorkos call`), and none gets an MCP tool. On
 * an agent computer the account is the hub's: the path gate refuses
 * `/api/cloud/*` there, and `agent-computer/hub-owned.ts` refuses these ids on
 * every other door.
 *
 * Every read answers `{ available: false }`, never an error, when this
 * computer holds no account key or the service does not serve the route, with
 * no request leaving the machine in the first case. A service that fails in
 * any other way answers `502 upstream_unavailable` with a fixed sentence and
 * nothing of the service's own words (`cloud-read-refusals.ts`).
 *
 * Nothing here names a plan or prints a price: plan-shaped strings are the
 * service's `displayName` fields and amounts its micro-unit decimal strings,
 * both passed through untouched.
 *
 * @module services/core/cloud/cloud-read-capabilities
 */
import { z } from 'zod';
import {
  BalanceSchema,
  CommunityNameCheckResponseSchema,
  CommunityShortNameSchema,
  EntitlementsSchema,
  MemberSchema,
  NudgeSchema,
  OrgSchema,
  SeatSchema,
  type Member,
  type CommunityNameCheckResponse,
  type Nudge,
  type OffersResponse,
  type Org,
  type Seat,
  type UsageResponse,
} from '@dork-labs/cloud-api';
import type {
  CloudCommunityNameCheckResponse,
  CloudLinkSummary,
  CloudMembersResponse,
  CloudNudgeResponse,
  CloudOffersResponse,
  CloudOrgsResponse,
  CloudPlanResponse,
  CloudSeatsResponse,
  CloudUsageResponse,
} from '@dorkos/shared/cloud-schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';
import { logger, logError } from '../../../lib/logger.js';
import {
  listMembers,
  listOrgs,
  listSeats,
  readNudge,
  readPlanOverview,
  readUsage,
  type PlanOverview,
  type UsageGrouping,
} from './plan.js';
import { readOffers } from './billing-pages.js';
import { checkCommunityName } from './hosted-communities.js';
import { isCloudLinked, problemOf } from './v1-client.js';
import { CLOUD_READ_SENTENCES as SAYS } from './cloud-read-refusals.js';
import {
  CloudLinkSummarySchema,
  CloudOffersSchema,
  CloudUsageSchema,
} from './cloud-read-schemas.js';

/**
 * What the reads ask. This folder's own reads are {@link CLOUD_FOLDER_READS};
 * the link summary and the spaces switch live in other domains, so the
 * composition root hands them over (`self-description/dorkos-registry.ts`).
 */
export interface CloudAccountReads {
  /** The settled link summary; throws until boot has made the link manager. */
  linkSummary(): CloudLinkSummary;
  /** Whether the spaces experiment is on: the hosted-space gate's answer. */
  spacesEnabled(): boolean;
  /** Whether this computer holds an account key. */
  isLinked(): boolean;
  /** The plan's entitlements and credit position, or null with nothing to show. */
  plan(): Promise<PlanOverview | null>;
  /**
   * One grouped usage window, or null with nothing to show.
   *
   * @param grouping - How to group it.
   */
  usage(grouping: UsageGrouping): Promise<UsageResponse | null>;
  /** The service's plan comparison, or null without one. */
  nudge(): Promise<Nudge | null>;
  /** What the service will sell this account, or null with nothing to show. */
  offers(): Promise<OffersResponse | null>;
  /**
   * Whether a web address is free, or null when unlinked.
   *
   * @param name - A name that obeys the contract's grammar.
   */
  nameCheck(name: string): Promise<CommunityNameCheckResponse | null>;
  /** The organizations this account belongs to (the service's first page), or null. */
  orgs(): Promise<Org[] | null>;
  /**
   * One organization's seats (the first page), or null.
   *
   * @param orgId - The organization.
   */
  seats(orgId: string): Promise<Seat[] | null>;
  /**
   * Who could hold a person seat in one organization (the first page), or null.
   *
   * @param orgId - The organization.
   */
  members(orgId: string): Promise<Member[] | null>;
}

/** This folder's own reads, as the hand routes called them. */
export const CLOUD_FOLDER_READS: Omit<CloudAccountReads, 'linkSummary' | 'spacesEnabled'> = {
  isLinked: () => isCloudLinked(),
  plan: () => readPlanOverview(),
  usage: (grouping) => readUsage(grouping),
  nudge: () => readNudge(),
  offers: () => readOffers(),
  nameCheck: (name) => checkCommunityName(name),
  orgs: () => listOrgs(),
  seats: (orgId) => listSeats(orgId),
  members: (orgId) => listMembers(orgId),
};

/** Why these reads need no permission area. */
const AREA_NOTE = 'reading the DorkOS account’s own plan, usage and link state';

/** What every read answers when there is nothing to show. */
const Unavailable = z.object({ available: z.literal(false) });

/**
 * Log an unexpected `/v1` failure and refuse with the fixed sentence, never the
 * service's own words. "Unexpected" excludes unlinked and route absent, which
 * the readers already fold into `available: false`.
 *
 * @param error - What the read rejected with.
 * @param what - What was being read, for the log line.
 * @param sentence - The sentence the hand route said.
 */
function readFailed(error: unknown, what: string, sentence: string = SAYS.unreachable): never {
  const cause = problemOf(error);
  logger.warn(`[Cloud] Could not read ${what}`, {
    ...logError(error),
    code: cause?.code,
    status: cause?.status,
  });
  throw new CapabilityToolError({ code: 'CLOUD_ACCOUNT_UNREACHABLE', error: sentence });
}

/** The groupings `GET /v1/usage` accepts, restated so a query string cannot widen them. */
const UsageGroupingSchema = z.enum(['seat', 'model', 'day']).default('seat');

/**
 * The DorkOS account's reads, on every server; in this order the mount serves them.
 *
 * @param reads - Where they read: {@link CLOUD_FOLDER_READS} plus the link
 *   summary and the spaces switch, or a test's own.
 */
export function createCloudReadDomain(reads: CloudAccountReads): CapabilityDomain {
  /** `cloud.link_summary`: whether this computer is linked, settled. */
  const linkSummaryCapability = defineCapability({
    id: 'cloud.link_summary',
    title: 'Read whether this computer is linked to a DorkOS account',
    description:
      'Whether this computer is linked to a DorkOS account, the account’s label, and when it ' +
      'last answered. The settled summary Settings first renders; it reaches no service.',
    tier: 'observe',
    area: null,
    areaNote: AREA_NOTE,
    input: z.object({}),
    output: CloudLinkSummarySchema,
    surfaces: { http: { method: 'get', path: '/api/cloud/status' } },
    invoke: async () => {
      try {
        return reads.linkSummary();
      } catch {
        throw new CapabilityToolError({ code: 'CLOUD_LINK_NOT_READY', error: SAYS.notReady });
      }
    },
  });

  /** `cloud.plan`: the plan card's entitlements and credit position. */
  const planCapability = defineCapability({
    id: 'cloud.plan',
    title: 'Read the DorkOS account’s plan and credit position',
    description:
      'What the DorkOS account’s plan includes and its credit position, as the service sent ' +
      'them. `balance` is null when the service serves no credit position. ' +
      '`{ "available": false }` when this computer is not linked or the service serves no plan.',
    tier: 'observe',
    area: null,
    areaNote: AREA_NOTE,
    input: z.object({}),
    output: z.union([
      Unavailable,
      z.object({
        available: z.literal(true),
        entitlements: EntitlementsSchema,
        balance: BalanceSchema.nullable(),
      }),
    ]),
    surfaces: { http: { method: 'get', path: '/api/cloud/plan' } },
    invoke: async (): Promise<CloudPlanResponse> => {
      try {
        const overview = await reads.plan();
        return overview === null
          ? { available: false }
          : { available: true, entitlements: overview.entitlements, balance: overview.balance };
      } catch (err) {
        return readFailed(err, 'the plan');
      }
    },
  });

  /** `cloud.usage`: one grouped usage window for the credits gauge. */
  const usageCapability = defineCapability({
    id: 'cloud.usage',
    title: 'Read the DorkOS account’s usage',
    description:
      'The last 30 days of inference on the DorkOS account, grouped by `seat` (the default), ' +
      '`model` or `day`, with the latest settled period of each other charge. ' +
      '`{ "available": false }` when this computer is not linked or the service serves no usage.',
    tier: 'observe',
    area: null,
    areaNote: AREA_NOTE,
    input: z.object({
      // Kept raw: one wrong or repeated grouping refuses with the hand route's sentence.
      groupBy: z
        .union([z.string(), z.array(z.string())])
        .optional()
        .describe('How to group: `seat`, `model` or `day`. `seat` when left out.'),
    }),
    output: z.union([
      Unavailable,
      z.object({ available: z.literal(true), usage: CloudUsageSchema }),
    ]),
    surfaces: { http: { method: 'get', path: '/api/cloud/usage' } },
    invoke: async (_deps, { groupBy }): Promise<CloudUsageResponse> => {
      const grouping = UsageGroupingSchema.safeParse(groupBy);
      if (!grouping.success) {
        throw new CapabilityToolError({
          code: 'CLOUD_USAGE_GROUPING_INVALID',
          error: SAYS.usageGrouping,
        });
      }
      try {
        const usage = await reads.usage(grouping.data);
        return usage === null ? { available: false } : { available: true, usage };
      } catch (err) {
        return readFailed(err, 'usage');
      }
    },
  });

  /** `cloud.nudge`: the service's already-reduced plan comparison, when there is one. */
  const nudgeCapability = defineCapability({
    id: 'cloud.nudge',
    title: 'Read the DorkOS account’s plan suggestion',
    description:
      'The comparison the service already worked out between the account’s plan and one that ' +
      'would suit its usage, when it has one. `{ "available": false }` otherwise, and also when ' +
      'the service fails: a suggestion is optional and never an error.',
    tier: 'observe',
    area: null,
    areaNote: AREA_NOTE,
    input: z.object({}),
    output: z.union([Unavailable, z.object({ available: z.literal(true), nudge: NudgeSchema })]),
    surfaces: { http: { method: 'get', path: '/api/cloud/nudge' } },
    invoke: async (): Promise<CloudNudgeResponse> => {
      try {
        const nudge = await reads.nudge();
        return nudge === null ? { available: false } : { available: true, nudge };
      } catch (err) {
        // A nudge is an optional affordance; an unwell service hides it rather than
        // turning the settings page red.
        logger.warn('[Cloud] Could not read the nudge', logError(err));
        return { available: false };
      }
    },
  });

  /** `cloud.offers`: what the service will sell this account, as it sent it. */
  const offersCapability = defineCapability({
    id: 'cloud.offers',
    title: 'Read what the DorkOS account can buy',
    description:
      'Everything the service will sell this account right now, exactly as it sent it and in its ' +
      'order. Each `skuId` goes back unchanged to `POST /api/cloud/billing/checkout`. ' +
      '`{ "available": false }` when this computer is not linked or the service serves no offers.',
    tier: 'observe',
    area: null,
    areaNote: AREA_NOTE,
    input: z.object({}),
    output: CloudOffersSchema,
    surfaces: { http: { method: 'get', path: '/api/cloud/offers' } },
    invoke: async (): Promise<CloudOffersResponse> => {
      try {
        const offers = await reads.offers();
        return offers === null ? { available: false } : { available: true, offers };
      } catch (err) {
        return readFailed(err, 'offers');
      }
    },
  });

  /** `cloud.check_community_name`: whether a hosted space's web address is free right now. */
  const communityNameCheckCapability = defineCapability({
    id: 'cloud.check_community_name',
    title: 'Check whether a space’s web address is free',
    description:
      'Whether a web address for a new hosted space is free right now, and why not when it is ' +
      'taken or reserved. Advisory: starting the space checks again. `{ "available": false }` ' +
      'when this computer is not linked. Off, like every hosted-space route, while spaces are off.',
    tier: 'observe',
    area: null,
    areaNote: AREA_NOTE,
    input: z.object({
      // Kept raw: a name outside the grammar refuses with the hand route's sentence.
      name: z
        .union([z.string(), z.array(z.string())])
        .optional()
        .describe('The web address to check: lowercase letters, digits and dashes.'),
    }),
    output: z.union([
      Unavailable,
      z.object({ available: z.literal(true), check: CommunityNameCheckResponseSchema }),
    ]),
    surfaces: {
      http: { method: 'get', path: '/api/cloud/communities/name-check', noStore: true },
    },
    invoke: async (_deps, input): Promise<CloudCommunityNameCheckResponse> => {
      // The hosted-space gate's answer, first, as `gateCloudCommunities` gave it.
      if (!reads.spacesEnabled()) {
        throw new CapabilityToolError({ code: 'CLOUD_SPACES_SWITCHED_OFF', error: SAYS.spacesOff });
      }
      const name = CommunityShortNameSchema.safeParse(input.name);
      if (!name.success) {
        throw new CapabilityToolError({
          code: 'CLOUD_SPACE_ADDRESS_INVALID',
          error: SAYS.notAnAddress,
        });
      }
      if (!reads.isLinked()) return { available: false };
      try {
        const check = await reads.nameCheck(name.data);
        return check === null ? { available: false } : { available: true, check };
      } catch (err) {
        return readFailed(err, 'a web address', SAYS.spaceUnreachable);
      }
    },
  });

  return {
    name: 'cloud',
    capabilities: [
      linkSummaryCapability,
      planCapability,
      usageCapability,
      nudgeCapability,
      offersCapability,
      communityNameCheckCapability,
      ...orgReadCapabilities(reads),
    ],
  };
}

/** An organization's id, as its path names it. */
const OrgInput = z.object({ orgId: z.string().describe('The organization’s id.') });

/**
 * The organization and seat reads the seat surface shows, as their hand routes answered.
 *
 * @param reads - Where they read.
 */
function orgReadCapabilities(reads: CloudAccountReads) {
  /** `cloud.list_orgs`: the organizations this account belongs to. */
  const listOrgsCapability = defineCapability({
    id: 'cloud.list_orgs',
    title: 'List the organizations this account belongs to',
    description:
      'The first page the service answers, passed on as it parsed. Any caller past the ' +
      'sign-in gate may read it. `{ "available": false }` when this computer is not linked or ' +
      'the service does not serve them.',
    tier: 'observe',
    area: null,
    areaNote: AREA_NOTE,
    input: z.object({}),
    output: z.union([
      Unavailable,
      z.object({ available: z.literal(true), orgs: z.array(OrgSchema) }),
    ]),
    surfaces: { http: { method: 'get', path: '/api/cloud/orgs' } },
    invoke: async (): Promise<CloudOrgsResponse> => {
      try {
        const orgs = await reads.orgs();
        return orgs === null ? { available: false } : { available: true, orgs };
      } catch (err) {
        return readFailed(err, 'organizations');
      }
    },
  });

  /** `cloud.list_org_seats`: one organization's seats. */
  const listSeatsCapability = defineCapability({
    id: 'cloud.list_org_seats',
    title: 'List one organization’s seats',
    description:
      'The first page the service answers, passed on as it parsed. `{ "available": false }` ' +
      'when this computer is not linked or the service does not serve them.',
    tier: 'observe',
    area: null,
    areaNote: AREA_NOTE,
    input: OrgInput,
    output: z.union([
      Unavailable,
      z.object({ available: z.literal(true), seats: z.array(SeatSchema) }),
    ]),
    surfaces: { http: { method: 'get', path: '/api/cloud/orgs/{orgId}/seats' } },
    invoke: async (_deps, { orgId }): Promise<CloudSeatsResponse> => {
      try {
        const seats = await reads.seats(orgId);
        return seats === null ? { available: false } : { available: true, seats };
      } catch (err) {
        return readFailed(err, 'seats');
      }
    },
  });

  /** `cloud.list_org_members`: who could hold a person seat. */
  const listMembersCapability = defineCapability({
    id: 'cloud.list_org_members',
    title: 'List who could hold a person seat',
    description:
      'One organization’s members: the first page the service answers. ' +
      '`{ "available": false }` when this computer is not linked or the service does not ' +
      'serve them.',
    tier: 'observe',
    area: null,
    areaNote: AREA_NOTE,
    input: OrgInput,
    output: z.union([
      Unavailable,
      z.object({ available: z.literal(true), members: z.array(MemberSchema) }),
    ]),
    surfaces: { http: { method: 'get', path: '/api/cloud/orgs/{orgId}/members' } },
    invoke: async (_deps, { orgId }): Promise<CloudMembersResponse> => {
      try {
        const members = await reads.members(orgId);
        return members === null ? { available: false } : { available: true, members };
      } catch (err) {
        return readFailed(err, 'members');
      }
    },
  });

  return [listOrgsCapability, listSeatsCapability, listMembersCapability];
}
