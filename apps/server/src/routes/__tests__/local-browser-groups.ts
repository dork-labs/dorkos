/**
 * The Agent browser's human controls as the app serves them, for a route test with its own
 * browser: the doors on the capability mount, wired by boot's own wiring, then the hand routes.
 *
 * @module routes/__tests__/local-browser-groups
 */
import { noopLogger } from '@dorkos/shared/logger';

import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import type { MountedGroup } from '../../http/__tests__/hono-group-listener.js';
import type { LocalBrowserProfileDeps } from '../../services/core/runtime-doors/local-browser/local-browser-door-deps.js';
import { localBrowserDoorDomain } from '../../services/core/runtime-doors/local-browser/local-browser-doors.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import type { BrowserViewerRegistry } from '../../services/session/browser-viewers/viewer-registry.js';
import type { LocalBrowserService } from '../../services/session/local-browser/service.js';
import { wireLocalBrowserDoors } from '../../startup/steps/capability-wiring/local-browser/local-browser-door-wiring.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createLocalBrowserRoutes } from '../local-browser.js';

/**
 * The doors on their REST paths and on `/invoke`, then the hand routes, as the app mounts them.
 *
 * @param service - The browser service.
 * @param profiles - The profiles and their sharing rules.
 * @param viewers - The browser viewers, for a viewer's state read.
 */
export function localBrowserGroups(
  service: LocalBrowserService,
  profiles: LocalBrowserProfileDeps,
  viewers?: BrowserViewerRegistry
): readonly MountedGroup[] {
  const wired = wireLocalBrowserDoors(service, profiles);
  const registry = composeRegistry([localBrowserDoorDomain], { logger: noopLogger, ...wired });
  return [
    capabilityGroup(localBrowserDoorDomain, wired),
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    { path: '/api/local-browser', routes: createLocalBrowserRoutes(service, viewers) },
  ];
}
