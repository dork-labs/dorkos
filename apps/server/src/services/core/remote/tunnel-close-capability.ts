/**
 * Turning your own tunnel off, as the capability the mount serves on `DELETE /api/tunnel`, where
 * its hand route was (DOR-4978).
 *
 * Any caller the session gate lets in may turn it off, agents included, as before: turning it off
 * only narrows who can reach this computer. It never gates itself on `canExpose()` either (DOR-574
 * revisited, `routes/tunnel.ts` once said why): that answers "is login set up for exposure", not
 * "may this caller act", and gating on it stranded a running tunnel once login went off. A sign-in
 * on the network never reaches it: the central network list refuses `/api/tunnel` before routing.
 *
 * It stops the person's OWN tunnel only. DorkOS managed remote access has its own close
 * (DOR-2086), and never both are open at once. A stop that fails answers the hand route's own
 * `500` and sentence (`declarations/own-refusals.ts`); the error itself stays in the log.
 * Opening the tunnel stays a hand route, behind "Confirm it's you" (`routes/tunnel.ts`).
 *
 * @module services/core/remote/tunnel-close-capability
 */
import { z } from 'zod';

import {
  defineCapability,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';
import { ownRefusals } from '../capabilities/declarations/own-refusals.js';
import { tunnelManager } from '../tunnel-manager.js';
import { configManager } from '../config-manager.js';
import { logConfigWrite } from '../operator/config-write.js';
import { logger, logError } from '../../../lib/logger.js';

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
  invoke: async () => {
    try {
      await tunnelManager.stopOwnTunnel();
      const before = configManager.get('tunnel');
      configManager.set('tunnel', { ...before, enabled: false });
      logConfigWrite('the tunnel route', 'tunnel', before, configManager.get('tunnel'));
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
