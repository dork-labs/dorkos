/**
 * Cloud-link route — local HTTP API the client Settings panel uses to link this
 * instance to a DorkOS account, read the link state, and unlink
 * (accounts-and-auth P2, task 2.4).
 *
 * Thin over {@link getCloudLinkManager}: each handler validates nothing beyond
 * the empty bodies these endpoints take, delegates to the manager, and shapes
 * the response. These routes ride the app-wide session gate like any other
 * `/api/*` route and are INDEPENDENT of `config.auth.enabled`.
 *
 * ## The plan-aware half (DOR-2027)
 *
 * The routes below `/status` read the `/v1` contract through
 * `services/core/cloud`. They sit BESIDE the legacy link routes above rather
 * than replacing them, and every one of them answers `{ available: false }`
 * — never an error — when this instance holds no cloud credential or the
 * service does not serve that route. That is what lets the whole surface hide
 * itself on an install with no cloud account, with no request leaving the
 * machine.
 *
 * ## Who may write (DOR-2652)
 *
 * Every write here acts as the DorkOS account, on the one key this computer
 * holds, so every write is for the owner of this DorkOS and nobody
 * else: never an agent, and with login on never an API key or another signed-in
 * account (`routes/cloud-owner-bar.ts`). The reads stay open to any caller that
 * passed the session gate; they carry no credential and change nothing.
 *
 * Nothing here names a plan or prints a price. Plan-shaped strings are the
 * service's `displayName` fields and amounts are its micro-unit decimal
 * strings, both passed through untouched.
 *
 * @module routes/cloud
 */
import type { MiddlewareHandler } from 'hono';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { runtimeDisplayName, type RuntimeCapabilities } from '@dorkos/shared/agent-runtime';
import type {
  CloudAccountDeletionResponse,
  CloudAccountExportResponse,
  CloudBillingPage,
  CloudBillingSessionResponse,
  CloudMembersResponse,
  CloudNudgeResponse,
  CloudOffersResponse,
  CloudOrgsResponse,
  CloudPlanResponse,
  CloudSeatActionResponse,
  CloudSeatsResponse,
  CloudUsageResponse,
} from '@dorkos/shared/cloud-schemas';
import { getCloudLinkManager } from '../services/core/auth/cloud-link.js';
import {
  assignSeat,
  listMembers,
  listOrgs,
  listSeats,
  readNudge,
  readPlanOverview,
  readUsage,
  releaseSeat,
  type UsageGrouping,
} from '../services/core/cloud/plan.js';
import { isAbsent, isCloudLinked, problemOf } from '../services/core/cloud/v1-client.js';
import {
  openBillingPage,
  readOffers,
  requestAccountDeletion,
  requestAccountExport,
} from '../services/core/cloud/billing-pages.js';
import {
  creditsIsDefaultFor,
  dismissCreditsNotice,
  setCreditsDefault,
  undoFilledDefaults,
} from '../services/core/cloud/credits-defaults.js';
import { creditsKilled } from '../services/core/cloud/credits-availability.js';
import { creditsRuntimeViews, creditsStatus } from '../services/core/cloud/credits-runtimes.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import {
  problemRefusalUnlessOwner,
  runAccountWrite,
  type AccountOwnerWording,
} from './cloud-owner-bar.js';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, readJsonBody, sendProblem, validationProblem } from '@dorkos/http-kit';
import { honoRequestFacts } from '../http/request-facts.js';
import { readQuery } from '../http/request-query.js';
import { refuseFrontDoorChange, refuseUnlessAccountOwner } from '../lib/caller-authority.js';
import { logger, logError } from '../lib/logger.js';
import { createCloudCommunitiesRoutes } from './cloud-communities.js';
import { gateCloudCommunities } from '../middleware/spaces-enabled.js';
import { currentServerRole } from '../lib/server-role.js';
import { cloudWriteFailed, NOT_LINKED } from './cloud-write-answers.js';

const router = new Hono<ApiEnv>();

/**
 * What each account write says when it refuses a caller that is not the person
 * who owns this install (`routes/cloud-owner-bar.ts`). Every write below runs
 * the bar FIRST, before it reads its body or reaches the account, so a refused
 * caller learns nothing and changes nothing. Reads stay open: they carry no
 * credential and change nothing.
 */
const OWNER_ONLY = {
  linkStart: {
    personOnly: 'Only you can link this computer to a DorkOS account, from the DorkOS app.',
    action: 'link this computer to a DorkOS account',
  },
  linkCancel: {
    personOnly: 'Only you can stop linking this computer to a DorkOS account, from the DorkOS app.',
    action: 'stop linking this computer to a DorkOS account',
  },
  unlink: {
    personOnly: 'Only you can unlink this computer from its DorkOS account, from the DorkOS app.',
    action: 'unlink this computer from its DorkOS account',
  },
  linkCheck: {
    personOnly: 'Only you can check this computer’s DorkOS account link, from the DorkOS app.',
    action: 'check this computer’s DorkOS account link',
  },
  seats: {
    personOnly: 'Only you can change who holds a seat, from the DorkOS app.',
    action: 'change who holds a seat',
  },
  billing: {
    personOnly: 'Only you can open billing for your DorkOS account, from the DorkOS app.',
    action: 'open billing for the DorkOS account',
  },
  export: {
    personOnly: 'Only you can export your DorkOS account’s data, from the DorkOS app.',
    action: 'export the DorkOS account’s data',
  },
  deletion: {
    personOnly: 'Only you can delete your DorkOS account, from the DorkOS app while signed in.',
    action: 'delete the DorkOS account',
  },
  credits: {
    personOnly: 'Only you can choose what runs on your DorkOS credits, from the DorkOS app.',
    action: 'choose what runs on DorkOS credits',
  },
  creditsNotice: {
    personOnly: 'Only you can dismiss a note about your DorkOS credits, from the DorkOS app.',
    action: 'dismiss a note about DorkOS credits',
  },
} as const satisfies Record<string, AccountOwnerWording>;

/**
 * Hosted communities: "Start a community" and "Move a community here". Behind
 * the spaces experiment, off by default (DOR-2740); with it off, only where the
 * account signs in to the official space answers (spec
 * `official-community-space` D5).
 */
router.use('/communities/*', gateCloudCommunities());
router.route('/communities', createCloudCommunitiesRoutes());

/**
 * A hub belongs to DorkOS Cloud's assignment, through a key from its
 * environment (`DORKOS_HUB_INSTANCE_KEY`, DOR-2935), and is never linked to an
 * account the way a person's computer is: nobody links or unlinks it from
 * here. Reads, and the link check, stay open and report it unlinked.
 */
const HUB_LINKED_BY_CLOUD =
  'DorkOS Cloud manages this DorkOS. It can’t be linked or unlinked here.';
/** Hub assignment is managed by Cloud; pass every other request to its route. */
const hubLinkWriteBar: MiddlewareHandler<ApiEnv> = async (c, next) => {
  if (currentServerRole() === 'hub')
    return problem(c, 'hub_linked_by_cloud', { detail: HUB_LINKED_BY_CLOUD });
  await next();
};
router.post('/link-flows', hubLinkWriteBar);
router.delete('/link-flows/current', hubLinkWriteBar);
router.delete('/account-link', hubLinkWriteBar);

/** POST /api/cloud/link-flows — begin the device flow; returns codes to display. */
router.post('/link-flows', async (c) => {
  const refusal = problemRefusalUnlessOwner(honoRequestFacts(c), OWNER_ONLY.linkStart);
  if (refusal) return sendProblem(c, refusal);
  // Linking mints, and unlinking clears, the account key this computer holds:
  // a front-door change, made by the owner at this computer (DOR-2969).
  const frontDoor = refuseFrontDoorChange(honoRequestFacts(c), 'the DorkOS account link');
  if (frontDoor) return problem(c, 'operator_only', { detail: frontDoor.error });
  return runAccountWrite(c, {
    kind: 'cloud.link',
    target: 'account-link',
    input: {},
    reason: 'Link this computer to a DorkOS account.',
    run: async () => {
      try {
        const result = await getCloudLinkManager().startLink();
        return c.json(result);
      } catch (err) {
        logger.error('[Cloud] Failed to start device link', logError(err));
        return problem(c, 'upstream_unavailable', {
          detail: 'Couldn’t reach DorkOS to start linking. Try again shortly.',
        });
      }
    },
  });
});

/**
 * GET /api/cloud/account-link — the live link-flow state machine.
 *
 * Open to every caller, like the other reads, except for the code itself: a
 * code waiting for approval links this computer to whichever account approves
 * it, so only the person who may start a link (the owner bar) is shown it.
 */
router.get('/account-link', (c) => {
  const { pending, ...status } = getCloudLinkManager().getStatus();
  const mayLink = refuseUnlessAccountOwner(honoRequestFacts(c)) === undefined;
  return c.json(pending && mayLink ? { ...status, pending } : status);
});

/**
 * DELETE /api/cloud/link-flows/current — stop a link flow in progress, or dismiss the
 * note a finished relink left. A token exchange already in flight finishes
 * first and a key it issues is kept. Answers the state it settled in:
 * `linked` while this computer holds a key, else `idle`.
 */
router.delete('/link-flows/current', async (c) => {
  const refusal = problemRefusalUnlessOwner(honoRequestFacts(c), OWNER_ONLY.linkCancel);
  if (refusal) return sendProblem(c, refusal);
  return c.json(await getCloudLinkManager().cancelLink());
});

/** DELETE /api/cloud/account-link — withdraw locally before best-effort server-side revoke. */
router.delete('/account-link', async (c) => {
  const refusal = problemRefusalUnlessOwner(honoRequestFacts(c), OWNER_ONLY.unlink);
  if (refusal) return sendProblem(c, refusal);
  // Linking mints, and unlinking clears, the account key this computer holds:
  // a front-door change, made by the owner at this computer (DOR-2969).
  const frontDoor = refuseFrontDoorChange(honoRequestFacts(c), 'the DorkOS account link');
  if (frontDoor) return problem(c, 'operator_only', { detail: frontDoor.error });
  try {
    await getCloudLinkManager().unlink();
    return c.json({ ok: true });
  } catch (err) {
    logger.error('[Cloud] Unlink failed', logError(err));
    return problem(c, 'internal_error', { detail: 'Couldn’t unlink this computer. Try again.' });
  }
});

/** GET /api/cloud/status — settled linked/unlinked summary for Settings. */
router.get('/status', (c) => c.json(getCloudLinkManager().getSummary()));

/**
 * POST /api/cloud/account-link/checks — ask the DorkOS account, now, whether it still
 * accepts this computer, and answer the settled summary that results. A
 * computer whose account was deleted comes back unlinked with its key cleared;
 * a service that cannot be reached keeps the link. Never an error.
 */
router.post('/account-link/checks', async (c) => {
  // Owner-only, like the deletion it follows: it reaches the service on this
  // computer's key, and nothing an agent does needs it.
  const refusal = problemRefusalUnlessOwner(honoRequestFacts(c), OWNER_ONLY.linkCheck);
  if (refusal) return sendProblem(c, refusal);
  return c.json(await getCloudLinkManager().checkLink());
});

/**
 * Turn an unexpected `/v1` failure into a 502 without ever echoing a body.
 *
 * "Unexpected" excludes the two conditions the readers already fold into
 * `available: false` — unlinked, and route absent — so reaching here really does
 * mean the service is unwell.
 *
 * @param c - The request's context.
 * @param error - The value the read rejected with.
 * @param what - What was being read, for the log line.
 */
function cloudReadFailed(c: Context<ApiEnv>, error: unknown, what: string) {
  const cause = problemOf(error);
  logger.warn(`[Cloud] Could not read ${what}`, {
    ...logError(error),
    code: cause?.code,
    status: cause?.status,
  });
  return problem(c, 'upstream_unavailable', {
    detail: 'Couldn’t reach your DorkOS account. Try again shortly.',
  });
}

/** GET /api/cloud/plan — the plan card's entitlements + credit position. */
router.get('/plan', async (c) => {
  try {
    const overview = await readPlanOverview();
    const body: CloudPlanResponse =
      overview === null
        ? { available: false }
        : { available: true, entitlements: overview.entitlements, balance: overview.balance };
    return c.json(body);
  } catch (err) {
    return cloudReadFailed(c, err, 'the plan');
  }
});

/** The groupings `GET /v1/usage` accepts, restated so a query string cannot widen them. */
const UsageGroupingSchema = z.enum(['seat', 'model', 'day']).default('seat');

/** GET /api/cloud/usage — one grouped usage window for the credits gauge. */
router.get('/usage', async (c) => {
  const grouping = UsageGroupingSchema.safeParse(readQuery(c).groupBy);
  if (!grouping.success)
    return validationProblem(c, grouping.error, { detail: 'Group usage by seat, model or day.' });
  try {
    const usage = await readUsage(grouping.data as UsageGrouping);
    const body: CloudUsageResponse =
      usage === null ? { available: false } : { available: true, usage };
    return c.json(body);
  } catch (err) {
    return cloudReadFailed(c, err, 'usage');
  }
});

/** GET /api/cloud/nudge — the already-reduced comparison, when there is one. */
router.get('/nudge', async (c) => {
  try {
    const nudge = await readNudge();
    const body: CloudNudgeResponse =
      nudge === null ? { available: false } : { available: true, nudge };
    return c.json(body);
  } catch (err) {
    // A nudge is an optional affordance; an unwell service hides it rather than
    // turning the settings page red.
    logger.warn('[Cloud] Could not read the nudge', logError(err));
    return c.json({ available: false } satisfies CloudNudgeResponse);
  }
});

/** GET /api/cloud/orgs — the organizations this account belongs to. */
router.get('/orgs', async (c) => {
  try {
    const orgs = await listOrgs();
    const body: CloudOrgsResponse =
      orgs === null ? { available: false } : { available: true, orgs };
    return c.json(body);
  } catch (err) {
    return cloudReadFailed(c, err, 'organizations');
  }
});

/** GET /api/cloud/orgs/:orgId/seats — one organization's seats. */
router.get('/orgs/:orgId/seats', async (c) => {
  try {
    const seats = await listSeats(c.req.param('orgId'));
    const body: CloudSeatsResponse =
      seats === null ? { available: false } : { available: true, seats };
    return c.json(body);
  } catch (err) {
    return cloudReadFailed(c, err, 'seats');
  }
});

/** GET /api/cloud/orgs/:orgId/members — who could hold a person seat. */
router.get('/orgs/:orgId/members', async (c) => {
  try {
    const members = await listMembers(c.req.param('orgId'));
    const body: CloudMembersResponse =
      members === null ? { available: false } : { available: true, members };
    return c.json(body);
  } catch (err) {
    return cloudReadFailed(c, err, 'members');
  }
});

/** The body `POST /api/cloud/seats/:seatId/assign` takes. Ids stay opaque strings. */
const SeatAssignBodySchema = z.object({
  subject: z.object({ kind: z.enum(['agent', 'user']), id: z.string().min(1) }),
});

/** POST /api/cloud/seats/:seatId/assign — give a seat to a person or an agent. */
router.post('/seats/:seatId/assign', async (c) => {
  const refusal = problemRefusalUnlessOwner(honoRequestFacts(c), OWNER_ONLY.seats);
  if (refusal) return sendProblem(c, refusal);
  // 200 with a refusal envelope, for the reason {@link cloudWriteFailed} gives.
  if (!isCloudLinked()) return c.json(NOT_LINKED);
  const parsed = SeatAssignBodySchema.safeParse(readJsonBody(c));
  if (!parsed.success)
    return validationProblem(c, parsed.error, { detail: 'Choose a person or an agent.' });
  return runAccountWrite(c, {
    kind: 'cloud.seats',
    target: c.req.param('seatId'),
    input: parsed.data,
    reason: 'Assign this DorkOS account seat.',
    run: async () => {
      try {
        const seat = await assignSeat(c.req.param('seatId'), parsed.data.subject);
        return c.json({ ok: true, seat } satisfies CloudSeatActionResponse);
      } catch (err) {
        return cloudWriteFailed(c, err, { what: 'change a seat' });
      }
    },
  });
});

/** POST /api/cloud/seats/:seatId/release — hand a seat back. */
router.post('/seats/:seatId/release', async (c) => {
  const refusal = problemRefusalUnlessOwner(honoRequestFacts(c), OWNER_ONLY.seats);
  if (refusal) return sendProblem(c, refusal);
  if (!isCloudLinked()) return c.json(NOT_LINKED);
  try {
    await releaseSeat(c.req.param('seatId'));
    return c.json({ ok: true } satisfies CloudSeatActionResponse);
  } catch (err) {
    return cloudWriteFailed(c, err, { what: 'change a seat' });
  }
});

/** GET /api/cloud/offers — what the service will sell this account, as it sent it. */
router.get('/offers', async (c) => {
  try {
    const offers = await readOffers();
    const body: CloudOffersResponse =
      offers === null ? { available: false } : { available: true, offers };
    return c.json(body);
  } catch (err) {
    return cloudReadFailed(c, err, 'offers');
  }
});

/** The pages `POST /api/cloud/billing/:page` opens. */
const BillingPageSchema = z.enum(['portal', 'checkout', 'topup']);

/** The body a checkout takes: one opaque offer identifier from `GET /api/cloud/offers`. */
const CheckoutBodySchema = z.object({ skuId: z.string().min(1) });

/** What each billing page is called when it is not available on this account. */
const BILLING_ABSENT: Record<CloudBillingPage, string> = {
  portal: 'Billing isn’t available on your account yet.',
  // Not found here is as likely an offer that left the list as a route not
  // served, so the sentence says only what is true of both.
  checkout: 'That plan isn’t available right now.',
  topup: 'Adding credits isn’t available on your account yet.',
};

/**
 * POST /api/cloud/billing/:page — start a session on one billing page and
 * answer with its web address.
 *
 * `portal` is where a plan is changed or ended and invoices live, `checkout`
 * starts one offer, `topup` buys credits. The answer is only an address for
 * the person's own browser; nothing is paid here. A refusal answers 200, for
 * the reason {@link cloudWriteFailed} gives.
 */
router.post('/billing/:page', async (c) => {
  const refusal = problemRefusalUnlessOwner(honoRequestFacts(c), OWNER_ONLY.billing);
  if (refusal) return sendProblem(c, refusal);
  const page = BillingPageSchema.safeParse(c.req.param('page'));
  if (!page.success) return problem(c, 'not_found', { detail: 'That billing page doesn’t exist.' });
  let skuId: string | undefined;
  if (page.data === 'checkout') {
    const parsed = CheckoutBodySchema.safeParse(readJsonBody(c));
    if (!parsed.success) return validationProblem(c, parsed.error, { detail: 'Choose an offer.' });
    skuId = parsed.data.skuId;
  }
  // A short-lived page address is not something to keep in any cache.
  c.header('Cache-Control', 'no-store');
  if (!isCloudLinked()) return c.json(NOT_LINKED);
  return runAccountWrite(c, {
    kind: 'cloud.billing',
    target: page.data,
    input: { page: page.data, skuId: skuId ?? null },
    reason: 'Open the DorkOS account billing page.',
    run: async () => {
      try {
        const url = await openBillingPage({ kind: page.data, skuId });
        return c.json({ ok: true, url } satisfies CloudBillingSessionResponse);
      } catch (err) {
        return cloudWriteFailed(c, err, {
          what: `open the ${page.data} page`,
          absent: BILLING_ABSENT[page.data],
        });
      }
    },
  });
});

/**
 * POST /api/cloud/account/exports — ask for a copy of everything the account
 * holds. When the answer already carries a download link, it is here; until
 * then, asking again is how to get it. Sent `no-store`.
 */
router.post('/account/exports', async (c) => {
  c.header('Cache-Control', 'no-store');
  const refusal = problemRefusalUnlessOwner(honoRequestFacts(c), OWNER_ONLY.export);
  if (refusal) return sendProblem(c, refusal);
  if (!isCloudLinked()) return c.json(NOT_LINKED);
  return runAccountWrite(c, {
    kind: 'cloud.export',
    target: 'account-export',
    input: {},
    reason: 'Export your DorkOS account data.',
    run: async () => {
      try {
        const job = await requestAccountExport();
        const body: CloudAccountExportResponse = {
          ok: true,
          export: {
            requestedAt: job.requestedAt,
            readyAt: job.readyAt,
            downloadUrl: job.downloadUrl,
            emailRequested: job.emailRequested,
          },
        };
        return c.json(body);
      } catch (err) {
        return cloudWriteFailed(c, err, {
          what: 'request an account export',
          absent: 'Exporting your data isn’t available on your account yet.',
        });
      }
    },
  });
});

/**
 * POST /api/cloud/account/deletion — ask for the DorkOS account to be
 * deleted. Nothing is deleted here: the service emails the account a
 * confirmation link, and the account goes only when the person follows it.
 * Once it has, `POST /api/cloud/account-link/checks` finds this computer unlinked.
 * A refusal answers 200, for the reason {@link cloudWriteFailed} gives.
 */
router.post('/account/deletion', async (c) => {
  c.header('Cache-Control', 'no-store');
  // Only the owner of this DorkOS may ask to end the account, never an
  // agent: not one that names itself, not one holding an approval token, and,
  // with login on, not one presenting the person's API key instead of a
  // browser session, nor a person signed in to some other account.
  const refusal = problemRefusalUnlessOwner(honoRequestFacts(c), OWNER_ONLY.deletion);
  if (refusal) return sendProblem(c, refusal);
  if (!isCloudLinked()) return c.json(NOT_LINKED);
  return runAccountWrite(c, {
    kind: 'cloud.delete',
    target: 'account-deletion',
    input: {},
    reason: 'Request deletion of your DorkOS account.',
    run: async () => {
      try {
        const deletion = await requestAccountDeletion();
        const body: CloudAccountDeletionResponse = {
          ok: true,
          deletion: {
            requestedAt: deletion.requestedAt,
            confirmationSentTo: deletion.confirmationSentTo,
            confirmBy: deletion.confirmBy,
          },
        };
        return c.json(body);
      } catch (err) {
        return cloudWriteFailed(c, err, {
          what: 'ask to delete the account',
          absent: 'Deleting your account from the app isn’t available on your account yet.',
          // The request may have reached the service, and the email gone, before
          // the answer was lost, so "couldn't reach" could be untrue.
          unconfirmed:
            'We couldn’t confirm your request went through. A link may already be on its way, so check your email before asking again.',
        });
      }
    },
  });
});

/**
 * GET /api/cloud/credits — whether DorkOS credits can be chosen here, which
 * runtimes they reach, who chose them as a default, and the notices owed about
 * choices made for the person. Carries no credential.
 */
router.get('/credits', async (c) => {
  return c.json(await creditsStatus());
});

const CreditsDefaultBodySchema = z.object({
  runtime: z.string().min(1),
  useCredits: z.boolean(),
});

/**
 * PUT /api/cloud/credits/default — a person's choice for one runtime's default:
 * run new work on DorkOS credits, or go back to the runtime's own sign-in.
 * Recorded as chosen by the person (ADR 261001-000811). Refuses a runtime
 * credits do not reach (undeclared, or its protocol not served), and turning
 * credits ON while they cannot be had,
 * so nothing is ever set that would refuse every turn.
 */
router.put('/credits/default', async (c) => {
  const refusal = problemRefusalUnlessOwner(honoRequestFacts(c), OWNER_ONLY.credits);
  if (refusal) return sendProblem(c, refusal);
  const parsed = CreditsDefaultBodySchema.safeParse(readJsonBody(c));
  if (!parsed.success) {
    return validationProblem(c, parsed.error, {
      detail: 'Name a runtime and whether to use credits.',
    });
  }
  const { runtime, useCredits } = parsed.data;
  // A runtime whose credits choice moves the whole runtime (OpenCode: one
  // process, restarted on the other side) is not switched while it is in the
  // middle of a reply: that reply would end, or run on what was switched away
  // from. The person is told why, and nothing changes.
  const live = runtimeRegistry.listRuntimes().find((candidate) => candidate.type === runtime) as
    { hasRunningTurns?: () => boolean; getCapabilities(): RuntimeCapabilities } | undefined;
  // A change that changes nothing is never refused.
  const changes = creditsIsDefaultFor(runtime) !== useCredits;
  if (
    changes &&
    live?.getCapabilities().credits?.scope === 'runtime' &&
    live.hasRunningTurns?.() === true
  ) {
    return problem(c, 'runtime_busy', {
      detail: `${runtimeDisplayName(runtime)} is in the middle of a reply. Switch once it finishes.`,
    });
  }
  if (useCredits) {
    const view = creditsRuntimeViews().find((candidate) => candidate.type === runtime);
    if (!view?.wired) {
      return problem(c, 'invalid_request', {
        detail: 'That runtime can’t run on DorkOS credits yet.',
      });
    }
    if (creditsKilled()) {
      return problem(c, 'credits_off', { detail: 'DorkOS credits are off on this computer.' });
    }
    if (!isCloudLinked()) {
      return problem(c, 'cloud_not_linked', { detail: 'Sign in to your DorkOS account first.' });
    }
  }
  const run = async () => {
    setCreditsDefault(runtime, useCredits);
    return c.json(await creditsStatus());
  };
  if (!useCredits) return run();
  return runAccountWrite(c, {
    kind: 'cloud.credits',
    target: runtime,
    input: parsed.data,
    reason: 'Run new work on DorkOS credits.',
    run,
  });
});

/**
 * POST /api/cloud/credits/undo-filled — put back every runtime DorkOS set to
 * credits on a new link, leaving the person's own picks alone ("Undo all").
 */
router.post('/credits/undo-filled', async (c) => {
  const refusal = problemRefusalUnlessOwner(honoRequestFacts(c), OWNER_ONLY.credits);
  if (refusal) return sendProblem(c, refusal);
  undoFilledDefaults();
  return c.json(await creditsStatus());
});

const CreditsNoticeDismissBodySchema = z.object({
  kind: z.enum(['filled', 'offer', 'signed-in']),
  runtime: z.string().min(1).optional(),
});

/** POST /api/cloud/credits/notices/dismiss — settle one notice without changing any choice. */
router.post('/credits/notices/dismiss', async (c) => {
  const refusal = problemRefusalUnlessOwner(honoRequestFacts(c), OWNER_ONLY.creditsNotice);
  if (refusal) return sendProblem(c, refusal);
  const parsed = CreditsNoticeDismissBodySchema.safeParse(readJsonBody(c));
  if (!parsed.success)
    return validationProblem(c, parsed.error, { detail: 'Name the notice to dismiss.' });
  dismissCreditsNotice(parsed.data);
  return c.json(await creditsStatus());
});

export default router;
