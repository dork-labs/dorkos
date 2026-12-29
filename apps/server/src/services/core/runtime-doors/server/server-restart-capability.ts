/**
 * Restarting this server as the capability the mount serves on `POST /api/admin/restart`
 * (DOR-4978): the same answers the hand route had.
 *
 * While the desktop app runs the server it answers `managed_by_desktop` before anything else
 * (`http.precheck: 'desktop-managed'`), ahead of the limit. It counts in the one budget that ending
 * this process has, shared with the hand `POST /api/admin/resets` (`http.rateLimit.budget`,
 * `routes/admin.ts`). A program's key needs Full autonomy. There is no MCP tool.
 *
 * **Every restart leaves an Activity line that names who asked.** An agent's own call already gets
 * one (`agent-identity/capability-attribution.ts`), so the restart writes the line for everyone else.
 *
 * @module services/core/runtime-doors/server/server-restart-capability
 */
import { z } from 'zod';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../capabilities/index.js';

/**
 * Who asked for a restart, for its Activity line: `recorded` when the line is written elsewhere,
 * `unidentified` when DorkOS cannot say.
 */
export type RestartAskedBy = 'person' | 'program' | 'unidentified' | 'recorded';

/** The running server's way to restart itself, once the answer has gone out. */
let restart: ((askedBy: RestartAskedBy) => void) | undefined;

/**
 * Install the running server's restart (`routes/admin.ts`), or clear it.
 *
 * @param next - Records who asked, then restarts after the answer; `undefined` clears it.
 */
export function setServerRestart(next: ((askedBy: RestartAskedBy) => void) | undefined): void {
  restart = next;
}

/** Who a call's own context says asked. */
function askedBy(context: CapabilityHandlerContext): RestartAskedBy {
  if (context.identity) return 'recorded';
  if (context.agentIdentityPresented) return 'unidentified';
  const kind = context.caller?.kind;
  return kind === 'person' || kind === 'program' ? kind : 'unidentified';
}

/** `admin.restart`: end this server process and start it again. */
const restartServerCapability = defineCapability({
  id: 'admin.restart',
  title: 'Restart the DorkOS server',
  description:
    'Ends this server process and starts it again. A device on your network is refused ' +
    '(`not_from_network`). When the desktop app runs this server it answers 409 instead, and ' +
    'the app’s own window does it through the desktop shell. Shares 3 requests in 5 minutes ' +
    'with resets. An API key needs Full autonomy. Deletes nothing.',
  tier: 'act',
  area: null,
  areaNote: 'restarting the server this app runs on; it deletes nothing',
  input: z.object({}),
  output: z.object({ message: z.string() }),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/admin/restart',
      precheck: 'desktop-managed',
      rateLimit: {
        windowMs: 5 * 60 * 1000,
        limit: 3,
        headers: 'legacy',
        detail: 'Too many admin requests. Try again later.',
        budget: 'admin',
      },
    },
  },
  httpErrors: {
    409: {
      description: '`managed_by_desktop`: the desktop app runs this server, so do it in the app',
    },
    503: {
      description: '`temporarily_unavailable`: DorkOS is still starting',
      says: {
        NOT_READY: { code: 'temporarily_unavailable', detail: 'DorkOS is still starting.' },
      },
    },
  },
  invoke: async (_deps, _input, context) => {
    if (!restart) {
      throw new CapabilityToolError({ code: 'NOT_READY', error: 'DorkOS is still starting.' });
    }
    restart(askedBy(context));
    return { message: 'Restart initiated.' };
  },
});

/** Running this server, as `/api/admin` had it. */
export const adminDomain: CapabilityDomain = {
  name: 'admin',
  capabilities: [restartServerCapability],
};
