/**
 * The person's extension doors, the mini app lists and the open decisions as the capability mount serves them
 * (`routes/capability-http.ts`), for route tests that used to mount the hand
 * routes: the real dispatcher and the real person bar, over a manager the test
 * chooses.
 *
 * @module services/extensions/http-capabilities/__tests__/extension-doors-fixture
 */
import { noopLogger, type Logger } from '@dorkos/shared/logger';
import { Hono } from 'hono';

import type { ApiEnv } from '../../../../http/api-chain.js';
import { createCapabilitiesInvokeRoutes } from '../../../../routes/capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../../../../routes/capability-http.js';
import { extensionCallDoorDeps } from '../../../../routes/extension-call-doors.js';
import {
  composeRegistry,
  type CapabilityInvocationObserver,
} from '../../../core/capabilities/index.js';
import { projectRegistry } from '../../../projects/project-registry.js';
import {
  activityActorForIdentity,
  personActivityActor,
} from '../../../record/activity/activity-actor.js';
import type { ExtensionManager } from '../../extension-manager.js';
import type { PersonForwardDeps } from '../../forward/person-forward.js';
import type { ExtensionCallDeps } from '../extension-call-deps.js';
import {
  extensionPersonDomain,
  type ExtensionPersonDeps,
} from '../extension-person-capabilities.js';
import { extensionListDomain } from '../extension-list-capabilities.js';
import { extensionDecisionListDomain } from '../extension-decision-list-capability.js';

const DOMAINS = [extensionPersonDomain, extensionListDomain, extensionDecisionListDomain];

/**
 * The doors' routes, at `/api/extensions/{id}/…`, and the lists' (DOR-4978), and the same
 * capabilities by id at `/api/capabilities/{id}/invoke`.
 *
 * @param manager - The manager the doors act on (a narrow fake is fine).
 * @param extra - The broadcast, the Activity feed, the waiting list's request code, the data
 *   directory, the trusted sources Mesh, and stand-ins for the forward and room services, when the test reads them.
 * @param log - The registry's log, for a test that reads what a failure writes.
 * @param observer - What each call is reported to, for a test that reads the audit log.
 */
export function extensionDoorRoutes(
  manager: Partial<ExtensionManager>,
  extra: Partial<Omit<ExtensionPersonDeps, 'manager'>> & {
    mesh?: PersonForwardDeps['mesh'];
    calls?: ExtensionCallDeps;
  } = {},
  log: Logger = noopLogger,
  observer?: CapabilityInvocationObserver
): Hono<ApiEnv> {
  const registry = composeRegistry(
    DOMAINS,
    {
      logger: log,
      ...extensionCallDoorDeps(extra.mesh ?? (() => undefined)),
      ...(extra.calls ? { extensionCallDeps: extra.calls } : {}),
      extensionDecisionListDeps: {
        manager,
        personActor: personActivityActor,
        ...(extra.activity ? { activity: extra.activity } : {}),
      },
      extensionPersonDeps: {
        manager: manager as ExtensionManager,
        broadcastReloaded: extra.broadcastReloaded ?? (() => {}),
        resolveProject:
          extra.resolveProject ?? ((dir, id) => projectRegistry.resolveWithin(dir, id)),
        projectsOf: extra.projectsOf ?? ((id) => projectRegistry.listForExtension(id)),
        personActor: personActivityActor,
        actorFor: ({ identity, agentIdentityPresented }) =>
          identity || agentIdentityPresented
            ? activityActorForIdentity(identity)
            : personActivityActor(),
        ...(extra.activity ? { activity: extra.activity } : {}),
        ...(extra.approvalRequestCode ? { approvalRequestCode: extra.approvalRequestCode } : {}),
        ...(extra.dorkHome ? { dorkHome: extra.dorkHome } : {}),
        ...(extra.getCwd ? { getCwd: extra.getCwd } : {}),
        ...(extra.trustedSources ? { trustedSources: extra.trustedSources } : {}),
      },
    },
    observer
  );
  const rest = createCapabilityHttpRoutes({
    registry: () => registry,
    capabilities: DOMAINS.flatMap((domain) => domain.capabilities),
    ports: { miniApp: (id) => manager.get?.(id) },
  });
  return new Hono<ApiEnv>()
    .route('/api/capabilities', createCapabilitiesInvokeRoutes(registry))
    .route('/', rest);
}
