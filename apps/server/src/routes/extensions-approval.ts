/**
 * What the person's mini app capabilities read from this server
 * (`services/extensions/http-capabilities/`, DOR-4978): allowing one to run its code
 * inside the DorkOS server process (DOR-516), "Allow all", taking a yes back, "Not now",
 * and the list the Activity inbox asks with (DOR-2517), whose request code is worked out
 * here. Every route they answer is on the capability mount, behind one person bar.
 *
 * The record they write is `extensions.approvedToRun` in `~/.dork/config.json`,
 * classified `operator-only`. Why that home and not a project file or an
 * approval, and what the gate buys in each posture: see
 * `services/extensions/extension-load-policy.ts`.
 *
 * There is deliberately no MCP tool twin for any of them. Every other extension
 * operation has one; approving does not, because the agent surface is exactly the
 * surface that must not be able to approve its own code. "Not now" has none
 * either: it answers the same consent question, and an agent that could answer
 * it could hide the question from the person.
 *
 * @module routes/extensions-approval
 */
import { hashApprovalInput } from '../services/core/approvals/approval-input-hash.js';
import { requestCodeForHash } from '@dorkos/shared/approval-text';
import type { ExtensionManager } from '../services/extensions/extension-manager.js';
import { extensionApprovalEffect } from '../services/extensions/step-up/extension-approval-snapshot.js';
import type { ActivityService } from '../services/record/activity/activity-service.js';
import { configManager } from '../services/core/config-manager.js';
import {
  activityActorForIdentity,
  personActivityActor,
} from '../services/record/activity/activity-actor.js';
import { broadcastExtensionReloaded } from './extensions.js';
import type { ExtensionPersonDeps } from '../services/extensions/http-capabilities/extension-person-capabilities.js';
import type { ExtensionDecisionListDeps } from '../services/extensions/http-capabilities/extension-decision-deps.js';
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
        extensionDecisionListDeps: { manager, activity, personActor: personActivityActor },
        extensionPersonDeps: {
          manager,
          activity,
          personActor: personActivityActor,
          // An agent header DorkOS can't resolve is never recorded as the person.
          actorFor: ({ identity, agentIdentityPresented }) =>
            identity || agentIdentityPresented
              ? activityActorForIdentity(identity)
              : personActivityActor(),
          ...(stores && { dorkHome: stores.dorkHome, getCwd: stores.getCwd }),
          resolveProject: (dir, id) => projectRegistry.resolveWithin(dir, id),
          projectsOf: (id) => projectRegistry.listForExtension(id),
          broadcastReloaded: broadcastExtensionReloaded,
          trustedSources: () => configManager.get('extensions').trustedSources ?? [],
          approvalRequestCode: (id) => approvalRequestCode(manager, id),
        },
      }
    : { extensionDecisionListDeps: { activity, personActor: personActivityActor } };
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
