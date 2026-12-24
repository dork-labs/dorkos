/**
 * The permission doors as the app serves them, for a route test: the preset, the defaults and an
 * Undo on the capability mount (its REST paths and `/invoke`), and the permission hand routes
 * beside them, all over one permission service.
 *
 * @module routes/__tests__/permission-write-mount
 */
import { noopLogger } from '@dorkos/shared/logger';

import type { MountedGroup } from '../../http/__tests__/hono-group-listener.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import {
  createPermissionsRoutes,
  writerForDecisionPass,
  type PermissionsRouterDeps,
} from '../permissions.js';
import {
  defaultsPatchRaises,
  presetRaises,
} from '../../services/core/auth/sessions/network-raise-guard.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { permissionViewsDomain } from '../../services/core/permissions/agent-permission-views.js';
import { setPermissionWrites } from '../../services/core/permissions/doors/permission-write-capabilities.js';

/**
 * Every permission door, over one service.
 *
 * The login lookup reaches the hand routes only. The mount's `decision-authority` bar reads the
 * live login setting (`resolveDecisionAuthority`'s own config read), so a test that wants login on
 * at the mount turns it on for real (`frontDoorStepUpHarness`, `permissions-step-up.test.ts`); in
 * a test that mocks the config, the mount runs with login off whatever `isLoginEnabled` says.
 *
 * @param deps - The service, and the hand routes' login lookup in tests.
 * @returns The groups to mount, in the app's order.
 */
export function permissionDoors(deps: PermissionsRouterDeps): MountedGroup[] {
  setPermissionWrites({
    permissions: deps.permissions,
    writerFor: writerForDecisionPass,
    presetRaises,
    defaultsPatchRaises,
  });
  const registry = composeRegistry([permissionViewsDomain], { logger: noopLogger });
  return [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: permissionViewsDomain.capabilities,
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    { path: '/api', routes: createPermissionsRoutes(deps) },
  ];
}
