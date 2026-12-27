/**
 * Closing managed remote access now, as the capability the mount serves on
 * `POST /api/remote-access/closures` (DOR-4978): the same answer the hand route had.
 *
 * **No bar, as on the hand route**: closing only narrows who can reach this computer and changes
 * no choice and no consent, and gating it once stranded an open tunnel (DOR-574). So a person or
 * an agent the login gate lets in may close it, with no permission area; an API key may by its
 * level (`lib/program-reach/key-writes.ts`). The central network list still refuses it on the
 * REST path from the network, and the mount refuses it from the network on `/invoke` (it declares
 * no network mode). There is no MCP tool.
 *
 * It answers with the full report, and the change reaches the other surfaces through the
 * `tunnel_status` event they already listen to.
 *
 * @module services/core/remote/doors/remote-access-close-capability
 */
import { z } from 'zod';
import { RemoteAccessReportSchema, type RemoteAccessReport } from '@dorkos/shared/schemas';

import {
  defineCapability,
  type CapabilityDefinition,
} from '../../capabilities/capability-definition.js';

/** What closing needs from the managed remote coordinator. */
export interface RemoteAccessClosePort {
  /** Where remote access stands right now. */
  report: () => Promise<RemoteAccessReport>;
  /** Close managed access now; nothing when it is not open. */
  close: () => void;
}

/**
 * Closing managed access, over a coordinator.
 *
 * @param port - The coordinator's report and close; read on each call.
 * @returns The capability, served on `/api/remote-access/closures`.
 */
export function createRemoteAccessClose(
  port: () => Promise<RemoteAccessClosePort>
): CapabilityDefinition {
  return defineCapability({
    id: 'remote-access.close',
    title: 'Close managed remote access now',
    description:
      'Closes DorkOS managed remote access at once: new requests are refused, and requests ' +
      'already running get a short time to finish. It changes no choice and no consent, so it ' +
      'may be opened again later. Answers with where remote access stands. A person or ' +
      'an agent may close it at any time; an API key may by its level.',
    tier: 'act',
    area: null,
    areaNote: 'closing only narrows who can reach this computer, so no permission area holds it',
    input: z.object({}),
    output: RemoteAccessReportSchema,
    surfaces: { http: { method: 'post', path: '/api/remote-access/closures' } },
    invoke: async () => {
      const coordinator = await port();
      coordinator.close();
      return coordinator.report();
    },
  });
}
