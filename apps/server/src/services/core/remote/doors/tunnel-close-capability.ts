/**
 * Turning off the person's own tunnel, as the capability the mount serves on
 * `DELETE /api/tunnel` (DOR-4978): the same answers the hand route had.
 *
 * **No bar, as on the hand route** (DOR-574): stopping only ever narrows who can reach this
 * computer, so a person or an agent the login gate lets in may turn it off, with no permission
 * area and no login check; an API key may by its level (`lib/program-reach/key-writes.ts`). A
 * close gated on `canExpose()` once stranded a running tunnel. The central network list still
 * refuses it on the REST path from the network, and the mount refuses it from the network on
 * `/invoke` (it declares no network mode). There is no MCP tool. Opening the tunnel sits beside
 * it, behind the front door (`tunnel-open-capability.ts`).
 *
 * It stops the person's OWN tunnel only and saves `tunnel.enabled: false`; DorkOS managed remote
 * access has its own close (`remote-access.close`). A failure is logged with its stack and
 * answered with one fixed sentence, never the error's own text.
 *
 * @module services/core/remote/doors/tunnel-close-capability
 */
import { z } from 'zod';

import { logError, logger } from '../../../../lib/logger.js';
import {
  defineCapability,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import { refuseFrontDoor } from './front-door-refusals.js';
import { createTunnelOpen, type OwnTunnelOpenPort } from './tunnel-open-capability.js';
import { tunnelStatusCapability } from './tunnel-status-capability.js';

/** What turning the tunnel off needs. */
export interface OwnTunnelClosePort {
  /** Stop the person's own tunnel, then save it as off. Rejects when either step fails. */
  closeOwnTunnel: () => Promise<void>;
}

/** The running server's port, installed by the tunnel routes (`routes/tunnel.ts`). */
let wired: OwnTunnelClosePort | undefined;

/**
 * Install the running server's way to turn the tunnel off, or clear it. The tunnel routes install
 * it when they are built, beside opening it, so this folder imports neither the tunnel manager nor
 * the settings store.
 *
 * @param next - The running server's port; `undefined` clears it.
 */
export function setOwnTunnelCloser(next: OwnTunnelClosePort | undefined): void {
  wired = next;
}

/**
 * The tunnel domain: turning the person's own tunnel off, and on, and reading where it stands
 * (`tunnel-status-capability.ts`).
 *
 * @param port - How to stop and save it, read on each call: the one the tunnel routes installed
 *   by default. Until one is installed, a call fails as a failed stop does.
 * @param opener - How to turn it on; the installed one by default.
 * @returns The domain, served on `/api/tunnel` and `GET /api/tunnel/status`.
 */
export function createTunnelDomain(
  port: () => OwnTunnelClosePort | undefined = () => wired,
  opener?: () => OwnTunnelOpenPort | undefined
): CapabilityDomain {
  const close = defineCapability({
    id: 'tunnel.close_tunnel',
    title: 'Turn off your own tunnel',
    description:
      'Stops your own tunnel and saves it as off. It never touches DorkOS managed remote ' +
      'access, which has its own close. A person or an agent may turn it off at any ' +
      'time; an API key may by its level.',
    tier: 'act',
    area: null,
    areaNote:
      'turning it off only narrows who can reach this computer, so no permission area holds it',
    input: z.object({}),
    output: z.object({ ok: z.literal(true) }),
    surfaces: { http: { method: 'delete', path: '/api/tunnel' } },
    httpErrors: {
      500: {
        description:
          '`internal_error`: the tunnel did not stop cleanly, so DorkOS can’t tell whether it ' +
          'is still on.',
      },
    },
    invoke: async () => {
      try {
        const tunnel = port();
        if (!tunnel) throw new Error('The tunnel routes have not installed their close yet.');
        await tunnel.closeOwnTunnel();
        return { ok: true as const };
      } catch (err) {
        logger.error('[Tunnel] Failed to stop', logError(err));
        refuseFrontDoor('TUNNEL_CLOSE_FAILED');
      }
    },
  });
  return {
    name: 'tunnel',
    capabilities: [close, createTunnelOpen(opener), tunnelStatusCapability],
  };
}
