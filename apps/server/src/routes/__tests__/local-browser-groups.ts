/**
 * The Agent browser's human controls as the app serves them, for a route test with its own
 * browser: the doors on the capability mount, wired by boot's own wiring, then the hand routes.
 *
 * @module routes/__tests__/local-browser-groups
 */
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import type { MountedGroup } from '../../http/__tests__/hono-group-listener.js';
import { localBrowserDoorDomain } from '../../services/core/runtime-doors/local-browser/local-browser-doors.js';
import type { BrowserViewerRegistry } from '../../services/session/browser-viewers/viewer-registry.js';
import type { LocalBrowserService } from '../../services/session/local-browser/service.js';
import { wireLocalBrowserDoors } from '../../startup/steps/capability-wiring/local-browser/local-browser-door-wiring.js';
import { createLocalBrowserRoutes } from '../local-browser.js';
import type { LocalBrowserProfileRouteDeps } from '../local-browser-profiles.js';

/**
 * Both groups, in the order the app mounts them.
 *
 * @param service - The browser service.
 * @param profiles - The profile routes' deps.
 * @param viewers - The browser viewers, for a viewer's state read.
 */
export function localBrowserGroups(
  service: LocalBrowserService,
  profiles: LocalBrowserProfileRouteDeps,
  viewers?: BrowserViewerRegistry
): [MountedGroup, MountedGroup] {
  return [
    capabilityGroup(localBrowserDoorDomain, wireLocalBrowserDoors(service, profiles)),
    { path: '/api/local-browser', routes: createLocalBrowserRoutes(service, profiles, viewers) },
  ];
}
