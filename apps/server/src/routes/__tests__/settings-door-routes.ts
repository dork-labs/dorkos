/**
 * The seven settings and agent-file doors that stand behind a person's bar on the capability mount
 * (DOR-4978), each as the routes the mount serves, for a test that asks them as every kind of
 * caller. Past its bar each refuses the input it is given or finds nothing to do.
 *
 * @module routes/__tests__/settings-door-routes
 */
import { Hono } from 'hono';
import type { CapabilityDeps, CapabilityDomain } from '../../services/core/capabilities/index.js';
import { ownerFactorsDomain } from '../../services/core/auth/factors/owner-factors-capability.js';
import { createCloudOwnerWriteDomain } from '../../services/core/cloud/doors/cloud-owner-writes.js';
import { communityMoveUploads } from '../../services/core/cloud/community-move-upload.js';
import { createTunnelOpen } from '../../services/core/remote/doors/tunnel-open-capability.js';
import { harnessWriteDomain } from '../../services/core/runtime-doors/settings/harness-write-capabilities.js';
import { instructionsViewDomain } from '../../services/core/runtime-doors/settings/instructions-view-capabilities.js';
import type { ApiEnv } from '../../http/api-chain.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { createOwnerFactorRoutes } from '../owner-factors.js';

const unused = async () => ({}) as never;

/** The unlink alone, over a link manager that does nothing. */
export const unlinkDomain: CapabilityDomain = {
  name: 'cloud',
  capabilities: createCloudOwnerWriteDomain({
    cancelLink: unused,
    checkLink: unused,
    unlink: unused,
    uploads: communityMoveUploads,
  }).capabilities.filter(({ id }) => id === 'cloud.unlink_account'),
};

/** Turning the own tunnel on, with no opener installed: past the bar it fails to start. */
export const tunnelOpenDomain: CapabilityDomain = {
  name: 'tunnel',
  capabilities: [createTunnelOpen(() => undefined)],
};

/** Deps that reach nothing: no folder, and no agent. */
export const NOTHING_THERE: Partial<CapabilityDeps> = {
  harnessWriteDeps: {
    sync: async () => ({ ok: false, refusal: 'missing' }),
    moveSkill: async () => ({ ok: false, refusal: 'missing' }),
  },
  instructionsViewDeps: { template: unused, agent: async () => undefined },
};

const served = (domain: CapabilityDomain) => (): Hono<ApiEnv> =>
  capabilityGroup(domain, NOTHING_THERE).routes;

/** `DELETE /api/cloud/account-link`. */
export const unlinkRoutes = served(unlinkDomain);
/** `PUT /api/tunnel`. */
export const tunnelOpenRoutes = served(tunnelOpenDomain);
/** `GET /api/owner-factors`. */
export const ownerFactorsRoutes = served(ownerFactorsDomain);
/** Every `/api/owner-factors` route as the app mounts them: the read, then the changes by hand. */
export function allOwnerFactorRoutes(): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();
  app.route('/', ownerFactorsRoutes());
  app.route('/api/owner-factors', createOwnerFactorRoutes());
  return app;
}
/** `POST /api/harness/syncs` and `POST /api/harness/adopt`. */
export const harnessWriteRoutes = served(harnessWriteDomain);
/**
 * The two harness writes declared as reads, as a made-up capability behind a bar is
 * (`bar-parity-harness.ts`), so the mount's network line for changes stays out of the way of it.
 */
export const harnessWriteBarRoutes = served({
  ...harnessWriteDomain,
  capabilities: harnessWriteDomain.capabilities.map((one) => ({
    ...one,
    tier: 'observe' as const,
  })),
});
/** The two instructions views. */
export const instructionsViewRoutes = served(instructionsViewDomain);
