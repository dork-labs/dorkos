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
 * ## What is left by hand (DOR-4978)
 *
 * Reading the live link-flow state (it shows the code only to the owner), unlinking (the owner
 * bar, then the front-door bar), and choosing a credits default (held only when it turns credits
 * on). Every other account read and write is a capability the mount serves
 * (`services/core/cloud/doors/cloud-domains.ts`). Each write here acts as the DorkOS account, on the
 * one key this computer holds, so it is for the owner of this DorkOS and nobody else: never an
 * agent, and with login on never an API key or another signed-in account
 * (`routes/cloud-owner-bar.ts`).
 *
 * Nothing here names a plan or prints a price. Plan-shaped strings are the
 * service's `displayName` fields and amounts are its micro-unit decimal
 * strings, both passed through untouched.
 *
 * @module routes/cloud
 */
import type { MiddlewareHandler } from 'hono';
import { Hono } from 'hono';
import { z } from 'zod';
import { runtimeDisplayName, type RuntimeCapabilities } from '@dorkos/shared/agent-runtime';
import { getCloudLinkManager } from '../services/core/auth/cloud-link.js';
import { isCloudLinked } from '../services/core/cloud/v1-client.js';
import { creditsIsDefaultFor, setCreditsDefault } from '../services/core/cloud/credits-defaults.js';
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
import { hubAccountLinkRefusal } from './cloud-account-prechecks.js';

const router = new Hono<ApiEnv>();

/**
 * What each account write says when it refuses a caller that is not the person
 * who owns this install (`routes/cloud-owner-bar.ts`). Every write below runs
 * the bar FIRST, before it reads its body or reaches the account, so a refused
 * caller learns nothing and changes nothing. Reads stay open: they carry no
 * credential and change nothing.
 */
const OWNER_ONLY = {
  unlink: {
    personOnly: 'Only you can unlink this computer from its DorkOS account, from the DorkOS app.',
    action: 'unlink this computer from its DorkOS account',
  },
  credits: {
    personOnly: 'Only you can choose what runs on your DorkOS credits, from the DorkOS app.',
    action: 'choose what runs on DorkOS credits',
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
 * and stopping a link flow are `cloud.start_link_flow` and `cloud.cancel_link_flow`,
 * whose `hub-account-link` precheck says the same.
 */
const hubLinkWriteBar: MiddlewareHandler<ApiEnv> = async (c, next) => {
  const refusal = hubAccountLinkRefusal();
  if (refusal) return sendProblem(c, refusal);
  await next();
};
router.delete('/account-link', hubLinkWriteBar);

// POST /api/cloud/link-flows and DELETE /api/cloud/link-flows/current are
// `cloud.start_link_flow` and `cloud.cancel_link_flow` on the capability mount (DOR-4978).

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

// The account's other reads and writes are capabilities on the mount (DOR-4978): status, plan,
// usage, nudge, offers, organizations, seats, members and credits; the link check; assigning and
// releasing a seat; billing, export and deletion; undoing filled credits and dismissing a notice
// (`services/core/cloud/doors/cloud-domains.ts`).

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

export default router;
