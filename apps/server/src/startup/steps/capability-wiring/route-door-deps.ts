/**
 * The deps of the A1 train's route-backed doors (DOR-4978), built for
 * {@link module:startup/steps/capabilities} from the route deps the hand routes
 * held, each only where its hand routes were mounted: closing a terminal, a
 * project's agent-file status, the installed Shapes, the claim feed (Relay on
 * and the claim feed's store up), the person's profile writes, and the Activity
 * row a removed chat connection leaves.
 *
 * @module startup/steps/capability-wiring/route-door-deps
 */
import type { CapabilityDeps } from '../../../services/core/capabilities/capability-definition.js';
import { claimFeedDepsFrom } from '../../../services/relay/claim-feed/claim-feed-capabilities.js';
import { harnessStatusReader } from '../../../services/harness/status-read.js';
import { shapeListDepsFrom } from '../../../services/shapes/shape-list-capability.js';
import type { HonoApiDeps } from '../../../http/hono-api.js';
import { profileDoorDeps } from '../../../routes/profile.js';
import { connectionRemovedRecorder } from '../../../routes/relay-adapters.js';

/**
 * The route-backed doors' deps, from the route deps the hand routes held.
 *
 * @param deps - The route deps startup built.
 */
export function routeDoorDeps(
  deps: Pick<
    HonoApiDeps,
    'terminal' | 'harness' | 'shapes' | 'relay' | 'unclaimedChats' | 'profile'
  >
): Pick<
  CapabilityDeps,
  | 'terminalCloseDeps'
  | 'harnessStatusDeps'
  | 'shapeListDeps'
  | 'claimFeedDeps'
  | 'profileDoorDeps'
  | 'recordConnectionRemoved'
> {
  return {
    // Closing a terminal, wherever one runs.
    ...(deps.terminal && {
      terminalCloseDeps: { destroy: deps.terminal.destroy.bind(deps.terminal) },
    }),
    // `harness.status` reads where the harness routes are mounted.
    ...(deps.harness && {
      harnessStatusDeps: { read: harnessStatusReader({ dorkHome: deps.harness.dorkHome }) },
    }),
    // The installed Shapes, where the marketplace mounted the Shape routes.
    ...(deps.shapes && { shapeListDeps: shapeListDepsFrom(deps.shapes) }),
    ...claimFeedDepsFrom(deps.relay !== undefined, deps.unclaimedChats),
    // The person's profile writes, on `/api/profile` beside its photo routes.
    ...(deps.profile && { profileDoorDeps: profileDoorDeps(deps.profile) }),
    // A removed chat connection in the Activity feed, as the person (DOR-4978).
    ...(deps.relay?.activity && {
      recordConnectionRemoved: connectionRemovedRecorder(deps.relay.activity),
    }),
  };
}
