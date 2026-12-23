/**
 * Turning your own tunnel off, as the capability the mount serves on `DELETE /api/tunnel`, where
 * its hand route was (DOR-4978).
 *
 * Any caller the session gate lets in may turn it off, agents included, as before: turning it off
 * only narrows who can reach this computer. It never gates itself on `canExpose()` either (DOR-574
 * revisited): that answers "is login set up for exposure", not "may this caller act", and gating
 * on it stranded a running tunnel once login went off. A sign-in on the network never reaches it:
 * the central network list refuses `/api/tunnel` before routing. No MCP surface.
 *
 * It stops the person's OWN tunnel only (DOR-2086). A stop that fails answers the hand route's own
 * `500` and sentence ({@link ownRefusals}); the error stays in the log. The stop and its config
 * write are the hand route's own (`closeOwnTunnel` in `routes/tunnel.ts`), wired in by the
 * composition layer (`tunnelCloseDeps`), so this module imports no tunnel code. Opening the tunnel
 * stays a hand route, behind "Confirm it's you".
 *
 * @module services/core/runtime-doors/tunnel-close-capability
 */
import { z } from 'zod';

import {
  defineCapability,
  ownRefusals,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';
import { logger, logError } from '../../../lib/logger.js';

/** What turning the tunnel off needs. */
interface TunnelCloseDeps {
  /** Stop your own tunnel and save it as off; throws when the stop fails. */
  readonly close: () => Promise<void>;
}

declare module '../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Turning your own tunnel off, on `DELETE /api/tunnel` (DOR-4978). */
    tunnelCloseDeps?: TunnelCloseDeps;
  }
}

/**
 * The deps, or a fault until boot hands them over.
 *
 * @param deps - The registry's deps.
 */
function tunnelCloseDepsOf(deps: CapabilityDeps): TunnelCloseDeps {
  if (!deps.tunnelCloseDeps) throw new Error('Turning the tunnel off is unavailable.');
  return deps.tunnelCloseDeps;
}

/** The close's own refusal, as its hand route answered it. */
export const TUNNEL_CLOSE_REFUSALS = ownRefusals({
  TUNNEL_STOP_FAILED: {
    status: 500,
    code: 'internal_error',
    detail: 'Couldn’t close your link. DorkOS can’t tell if it’s still on.',
    when: 'the tunnel did not stop cleanly, so DorkOS can’t tell whether it is still on',
  },
});

/** `tunnel.close_tunnel`: stop your own tunnel and save it as off. */
const closeTunnelCapability = defineCapability({
  id: 'tunnel.close_tunnel',
  title: 'Turn off your own tunnel',
  description:
    'Stops your own tunnel and saves it as off. Any caller the login gate lets in may turn it ' +
    'off, agents included: turning it off only narrows who can reach this computer. It never ' +
    'touches DorkOS managed remote access, which has its own close. Not from another device ' +
    'on your network.',
  tier: 'act',
  area: null,
  areaNote: 'turning off a way in, which only narrows who can reach this computer',
  input: z.object({}),
  output: z.object({ ok: z.literal(true) }),
  surfaces: { http: { method: 'delete', path: '/api/tunnel' } },
  httpErrors: TUNNEL_CLOSE_REFUSALS.httpErrors,
  invoke: async (deps) => {
    const { close } = tunnelCloseDepsOf(deps);
    try {
      await close();
      return { ok: true as const };
    } catch (err) {
      logger.error('[Tunnel] Failed to stop', logError(err));
      throw TUNNEL_CLOSE_REFUSALS.refuse('TUNNEL_STOP_FAILED');
    }
  },
});

/** Turning your own tunnel off, on every server as its hand route was. */
export const tunnelCloseDomain: CapabilityDomain = {
  name: 'tunnel',
  capabilities: [closeTunnelCapability],
};
