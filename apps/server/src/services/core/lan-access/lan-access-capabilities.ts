/**
 * Where network access stands, as the capability the mount serves on
 * `GET /api/lan-access` (DOR-4978): whether it is on, and the addresses
 * another device on the same network would use.
 *
 * The hand route asked nobody who was calling, so neither does this read: an
 * agent reads it as it could before, now also through `dorkos call`, and gets
 * no MCP tool for it. It writes nothing. The switch itself
 * (`POST /api/lan-access`) stays a hand route behind the front-door bar
 * (`routes/lan-access.ts`).
 *
 * @module services/core/lan-access/lan-access-capabilities
 */
import { z } from 'zod';
import { LanAccessStatusSchema, type LanAccessStatus } from '@dorkos/shared/schemas';

import { defineCapability, type CapabilityDomain } from '../capabilities/capability-definition.js';

/**
 * The network access read, over a status source.
 *
 * @param status - Where network access stands right now; read on each call.
 */
export function createLanAccessReadDomain(
  status: () => LanAccessStatus | Promise<LanAccessStatus>
): CapabilityDomain {
  return {
    name: 'lan-access',
    capabilities: [
      defineCapability({
        id: 'lan-access.status',
        title: 'Read whether network access is on',
        description:
          'Whether devices on the same network may open DorkOS, whether that works on this ' +
          'computer, and the addresses they would use. A read: it changes nothing.',
        tier: 'observe',
        area: null,
        areaNote: 'reading this computer’s own settings and statuses',
        input: z.object({}),
        output: LanAccessStatusSchema,
        surfaces: { http: { method: 'get', path: '/api/lan-access' } },
        invoke: async () => status(),
      }),
    ],
  };
}
