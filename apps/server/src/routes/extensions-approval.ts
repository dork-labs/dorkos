/**
 * The route a PERSON uses to take back the yes that lets one extension run its
 * code inside the DorkOS server process (DOR-516). Giving that yes, "Allow all",
 * "Not now" and the list the Activity inbox asks with (DOR-2517) are on the
 * capability mount (`services/extensions/http-capabilities/`, DOR-4978), behind the
 * same person bar; this file hands them what they read. Revoking stays a hand
 * route for now (its path's verb is an API-lint ratchet).
 *
 * The record it writes is `extensions.approvedToRun` in `~/.dork/config.json`,
 * classified `operator-only`. Why that home and not a project file or an
 * approval, and what the gate buys in each posture: see
 * `services/extensions/extension-load-policy.ts`.
 *
 * There is deliberately no MCP tool twin for these. Every other extension
 * operation has one; approving does not, because the agent surface is exactly the
 * surface that must not be able to approve its own code. "Not now" has none
 * either: it answers the same consent question, and an agent that could answer
 * it could hide the question from the person.
 *
 * @module routes/extensions-approval
 */
import { hashApprovalInput } from '../services/core/approvals/approval-input-hash.js';
import { requestCodeForHash } from '../services/core/request-code/request-code.js';
import type { Context, Hono } from 'hono';
import type { ExtensionManager } from '../services/extensions/extension-manager.js';
import { extensionApprovalEffect } from '../services/extensions/step-up/extension-approval-snapshot.js';
import type { ApiEnv } from '../http/api-chain.js';
import { problem } from '@dorkos/http-kit';
import { honoRequestFacts } from '../http/request-facts.js';
import type { ActivityService } from '../services/record/activity/activity-service.js';
import { logger } from '../lib/logger.js';
import { configManager } from '../services/core/config-manager.js';
import {
  personActivityActor,
  readActivityActor,
} from '../services/record/activity/activity-actor.js';
import { broadcastExtensionReloaded } from './extensions.js';
import { refusedNotAPerson } from './extensions-person-bar.js';
import { APPROVAL_BAR } from '../services/extensions/http-capabilities/extension-door-words.js';
import type { ExtensionPersonDeps } from '../services/extensions/http-capabilities/extension-person-capabilities.js';
import type { ExtensionDecisionListDeps } from '../services/extensions/http-capabilities/extension-decision-list-capability.js';
import { projectRegistry } from '../services/projects/project-registry.js';

/**
 * The person's extension doors on the capability mount (DOR-4978), over the
 * same manager, feed and broadcast these routes use. Absent when this server
 * runs no extensions, so the doors answer that no such action is here. The Inbox's
 * decision list answers on every server: with no extensions it lists nothing.
 *
 * @param manager - The extension manager, when extensions started.
 * @param activity - The Activity feed each change is recorded in.
 * @param stores - The data directory the extension routes keep each mini app's stores in, and
 *   the folder a project-scoped one keeps its data under.
 */
export function extensionPersonDoorDeps(
  manager: ExtensionManager | undefined,
  activity: Pick<ActivityService, 'emit'>,
  stores?: { readonly dorkHome: string; readonly getCwd: () => string | null }
): {
  extensionPersonDeps?: ExtensionPersonDeps;
  extensionDecisionListDeps: ExtensionDecisionListDeps;
} {
  return manager
    ? {
        extensionDecisionListDeps: { manager },
        extensionPersonDeps: {
          manager,
          activity,
          personActor: personActivityActor,
          ...(stores && { dorkHome: stores.dorkHome, getCwd: stores.getCwd }),
          resolveProject: (dir, id) => projectRegistry.resolveWithin(dir, id),
          projectsOf: (id) => projectRegistry.listForExtension(id),
          broadcastReloaded: broadcastExtensionReloaded,
          trustedSources: () => configManager.get('extensions').trustedSources ?? [],
          approvalRequestCode: (id) => approvalRequestCode(manager, id),
        },
      }
    : { extensionDecisionListDeps: {} };
}

/**
 * The request code a waiting mini app's card shows: the fingerprint of an
 * approval of the copy on disk now, as the sheet shows it.
 *
 * @param manager - The extension manager.
 * @param id - The waiting mini app's id.
 */
function approvalRequestCode(manager: ExtensionManager, id: string): string {
  return requestCodeForHash(hashApprovalInput(extensionApprovalEffect(manager.get(id))));
}

/** The answer for an id outside the router's pattern. */
const invalidId = (c: Context<ApiEnv>) =>
  problem(c, 'invalid_request', { detail: 'Use an extension id in lowercase, like my-extension.' });

/** The answer for an extension this computer does not have. */
const noSuchExtension = (c: Context<ApiEnv>, id: string) =>
  problem(c, 'not_found', { detail: `No extension named ${id} is installed.` });

/**
 * Mount the revoke route onto the extensions router.
 *
 * @param router - The extensions router to mount onto.
 * @param extensionManager - ExtensionManager instance for lifecycle operations.
 * @param safeExtId - The id pattern the parent router validates against, passed in
 *   so both files cannot drift to different notions of a valid extension id.
 * @param activity - The Activity feed the decision is recorded in, when the
 *   server has one.
 */
export function registerExtensionApprovalRoutes(
  router: Hono<ApiEnv>,
  extensionManager: ExtensionManager,
  safeExtId: RegExp,
  activity?: Pick<ActivityService, 'emit'>
): void {
  // GET /api/extensions/pending-approvals is `extensions.list_pending_approvals` on the
  // capability mount (`services/extensions/http-capabilities/`, DOR-4978); the request
  // code each waiting row shows the person comes from `approvalRequestCode` below.

  // PUT /api/extensions/:id/run-approval and POST /api/extensions/approve-set are
  // `extensions.approve_run` and `extensions.approve_set` on the capability mount (DOR-4978).

  // DELETE /api/extensions/:id/run-approval -- Withdraw that approval and stop the
  // extension's server-side code immediately.
  router.delete('/:id/run-approval', async (c) => {
    const id = c.req.param('id');
    try {
      if (!safeExtId.test(id)) return invalidId(c);
      const refused = refusedNotAPerson(c, APPROVAL_BAR);
      if (refused) return refused;

      const record = extensionManager.get(id);
      if (!record) return noSuchExtension(c, id);
      if (record.origin === 'core') {
        return problem(c, 'conflict', { detail: `${id} ships with DorkOS. Turn it off instead.` });
      }

      const extension = await extensionManager.revokeRunApproval(id);
      if (!extension) return noSuchExtension(c, id);

      await activity?.emit({
        // Always the person — the bar above refuses any caller naming itself an
        // agent — and read from the caller anyway, so every Activity entry on
        // this router derives who acted rather than asserting it (DOR-1801).
        ...readActivityActor(honoRequestFacts(c)),
        category: 'config',
        eventType: 'config.extension_updated',
        resourceType: 'extension',
        resourceId: id,
        resourceLabel: extension.manifest.name,
        summary: `Stopped ${extension.manifest.name} from running code inside DorkOS`,
      });

      broadcastExtensionReloaded([id]);

      return c.json({ extension });
    } catch (err) {
      logger.error(`[Extensions] Failed to revoke approval for ${id}`, err);
      return problem(c, 'internal_error', { detail: 'Couldn’t stop the extension. Try again.' });
    }
  });
}
