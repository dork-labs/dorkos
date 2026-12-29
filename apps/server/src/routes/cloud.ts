/**
 * What is left by hand under `/api/cloud`: the hosted-space routes, and what the read of this
 * instance's link to a DorkOS account answers (accounts-and-auth P2, task 2.4).
 *
 * These routes ride the app-wide session gate like any other `/api/*` route and are INDEPENDENT of
 * `config.auth.enabled`. Every other account read and write is a capability the mount serves
 * (`services/core/cloud/doors/cloud-domains.ts`, DOR-4978).
 *
 * Nothing here names a plan or prints a price. Plan-shaped strings are the
 * service's `displayName` fields and amounts are its micro-unit decimal
 * strings, both passed through untouched.
 *
 * @module routes/cloud
 */
import { Hono } from 'hono';
import { getCloudLinkManager } from '../services/core/auth/cloud-link.js';
import { setAccountLinkReader } from '../services/core/cloud/doors/cloud-link-read.js';
import type { ApiEnv } from '../http/api-chain.js';
import { createCloudCommunitiesRoutes } from './cloud-communities.js';
import { gateCloudCommunities } from '../middleware/spaces-enabled.js';

const router = new Hono<ApiEnv>();

/**
 * Hosted communities: "Start a community" and "Move a community here". Behind
 * the spaces experiment, off by default (DOR-2740); with it off, only where the
 * account signs in to the official space answers (spec
 * `official-community-space` D5).
 */
router.use('/communities/*', gateCloudCommunities());
router.route('/communities', createCloudCommunitiesRoutes());

// POST /api/cloud/link-flows and DELETE /api/cloud/link-flows/current are
// `cloud.start_link_flow` and `cloud.cancel_link_flow` on the capability mount, and
// DELETE /api/cloud/account-link is `cloud.unlink_account` (DOR-4978).

/**
 * What `cloud.get_account_link` (`GET /api/cloud/account-link`, DOR-4978) answers.
 *
 * Open to every caller, like the other reads, except for the code itself: a
 * code waiting for approval links this computer to whichever account approves
 * it, so only the person who may start a link (the owner bar) is shown it, and
 * the name a link would send, which only that person needs.
 */
setAccountLinkReader((request) => {
  const manager = getCloudLinkManager();
  const { pending, ...status } = manager.getStatus();
  if (request?.accountOwner !== true) return status;
  if (pending) return { ...status, pending };
  // Before a link starts, the name it would send, for the form to show (DOR-4991).
  const awaitsLink = status.state === 'idle' || status.state === 'expired';
  return awaitsLink ? { ...status, suggestedDeviceName: manager.suggestedDeviceName() } : status;
});

// The account's other reads and writes are capabilities on the mount (DOR-4978): status, plan,
// usage, nudge, offers, organizations, seats, members and credits; the link check; assigning and
// releasing a seat; billing, export and deletion; choosing a runtime's credits default, undoing
// filled credits and dismissing a notice
// (`services/core/cloud/doors/cloud-domains.ts`).

export default router;
