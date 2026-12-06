/**
 * Where remote access stands, as the capability the mount serves on
 * `GET /api/remote-access/report` (DOR-4978): the one report the Control
 * Center row, the beacon and the command palette read.
 *
 * The hand route asked nobody who was calling, so neither does this read: an
 * agent or a key reads it as it could before, now also through `dorkos call`,
 * and gets no MCP tool for it. It carries no secret and writes nothing. The
 * actions beside it (`POST /enrolment`, `/mode`, `/withdraw`, `/closures`) stay
 * hand routes behind their own bars (`routes/remote-access.ts`).
 *
 * @module services/core/remote/reads/remote-access-report-capability
 */
import { z } from 'zod';
import { RemoteAccessReportSchema, type RemoteAccessReport } from '@dorkos/shared/schemas';

import {
  defineCapability,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';

/**
 * The remote access read, over a report source.
 *
 * @param report - Where remote access stands right now; read on each call.
 */
export function createRemoteAccessReadDomain(
  report: () => Promise<RemoteAccessReport>
): CapabilityDomain {
  return {
    name: 'remote-access',
    capabilities: [
      defineCapability({
        id: 'remote-access.report',
        title: 'Read where remote access stands',
        description:
          'Which way of reaching this computer from elsewhere is chosen (off, your own tunnel or ' +
          'managed), where it stands, its address while it works, and how managed setup is ' +
          'going. Never a key or a token. A read: it changes nothing.',
        tier: 'observe',
        area: null,
        areaNote: 'reading this computer’s own settings and statuses',
        input: z.object({}),
        output: RemoteAccessReportSchema,
        surfaces: { http: { method: 'get', path: '/api/remote-access/report' } },
        invoke: async () => report(),
      }),
    ],
  };
}
