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
 * The organization and seat routes read the `/v1` contract through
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
 * passed the session gate; they carry no credential and change nothing. The
 * account's plain reads (status, plan, usage, nudge, offers) are
 * capabilities the mount serves (`services/core/cloud/cloud-read-capabilities.ts`),
 * and so are its held writes: starting a link, a seat, billing, an export and
 * a deletion (`services/core/cloud/cloud-account-capabilities.ts`).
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
  CloudMembersResponse,
  CloudOrgsResponse,
  CloudSeatActionResponse,
  CloudSeatsResponse,
} from '@dorkos/shared/cloud-schemas';
import { getCloudLinkManager } from '../services/core/auth/cloud-link.js';
import { listMembers, listOrgs, listSeats, releaseSeat } from '../services/core/cloud/plan.js';
import { isCloudLinked, problemOf } from '../services/core/cloud/v1-client.js';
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
import { refuseFrontDoorChange, refuseUnlessAccountOwner } from '../lib/caller-authority.js';
import { logger, logError } from '../lib/logger.js';
import { createCloudCommunitiesRoutes } from './cloud-communities.js';
import { gateCloudCommunities } from '../middleware/spaces-enabled.js';
import { cloudWriteFailed } from './cloud-write-answers.js';
import { NOT_LINKED } from '../services/core/cloud/cloud-write-refusals.js';
import { hubAccountLinkRefusal } from './cloud-account-prechecks.js';
import { ACCOUNT_DOOR_WORDING } from '../services/core/cloud/cloud-account-capabilities.js';

const router = new Hono<ApiEnv>();

/**
 * What each account write says when it refuses a caller that is not the person
 * who owns this install (`routes/cloud-owner-bar.ts`). Every write below runs
 * the bar FIRST, before it reads its body or reaches the account, so a refused
 * caller learns nothing and changes nothing. Reads stay open: they carry no
 * credential and change nothing.
 */
const OWNER_ONLY = {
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
  seats: ACCOUNT_DOOR_WORDING.seats,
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
 * here. Reads, and the link check, stay open and report it unlinked. Starting
 * a link is `cloud.start_link_flow`, whose `hub-account-link` precheck says the same.
 */
const hubLinkWriteBar: MiddlewareHandler<ApiEnv> = async (c, next) => {
  const refusal = hubAccountLinkRefusal();
  if (refusal) return sendProblem(c, refusal);
  await next();
};
router.delete('/link-flows/current', hubLinkWriteBar);
router.delete('/account-link', hubLinkWriteBar);

// POST /api/cloud/link-flows is `cloud.start_link_flow` on the capability mount (DOR-4978).

/**
 * GET /api/cloud/account-link — the live link-flow state machine.
 *
 * Open to every caller, like the other reads, except for the code itself: a
 * code waiting for approval links this computer to whichever account approves
 * it, so only the person who may start a link (the owner bar) is shown it, and
 * the name a link would send, which only that person needs.
 */
router.get('/account-link', (c) => {
  const manager = getCloudLinkManager();
  const { pending, ...status } = manager.getStatus();
  if (refuseUnlessAccountOwner(honoRequestFacts(c)) !== undefined) return c.json(status);
  if (pending) return c.json({ ...status, pending });
  // Before a link starts, the name it would send, for the form to show (DOR-4991).
  const awaitsLink = status.state === 'idle' || status.state === 'expired';
  return c.json(
    awaitsLink ? { ...status, suggestedDeviceName: manager.suggestedDeviceName() } : status
  );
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

// GET /api/cloud/status is `cloud.link_summary` on the capability mount (DOR-4978).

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

// GET /api/cloud/plan, /usage and /nudge are `cloud.plan`, `cloud.usage` and
// `cloud.nudge` on the capability mount (DOR-4978).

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

// POST /api/cloud/seats/:seatId/assign is `cloud.assign_seat` on the capability mount (DOR-4978).

/**
 * DELETE /api/cloud/seats/:seatId/assignment — hand a seat back: its
 * assignment goes away. The service still names this a release.
 */
router.delete('/seats/:seatId/assignment', async (c) => {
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

// GET /api/cloud/offers is `cloud.offers` on the capability mount (DOR-4978).

// POST /api/cloud/billing/:page, /account/exports and /account/deletion are
// `cloud.open_billing_page`, `cloud.request_account_export` and
// `cloud.request_account_deletion` on the capability mount (DOR-4978).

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
