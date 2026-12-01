/**
 * The server's real routing for a test: the one Hono app with every route
 * group mounted (`http/hono-api.ts`), served through the front door as
 * `index.ts` serves it.
 */
import type { RequestListener } from 'node:http';
import type { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
import { frontDoorListener } from '../front-door.js';
import { composeFrontDoor, type HonoApiDeps } from '../hono-api.js';
import { noopLogger } from '@dorkos/shared/logger';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { turnControlDomain } from '../../services/core/runtime-doors/turn-control-capabilities.js';
import {
  clientErrorDomain,
  type ClientErrorDeps,
} from '../../services/core/telemetry/client-error-capability.js';
import { readStateDoorDomain } from '../../services/identity/doors/read-state-capability.js';
import { readStateDoorDeps } from '../../routes/read-cursors.js';
// The composed app launches turns, which read agent facts through the port; wired as boot does.
import '../../services/core/agent-identity/__tests__/wire-test-facts.js';
import '../../__tests__/wire-member-directory.js';

/**
 * A Node request listener routing as the running server does
 * ({@link composeFrontDoor}). Build it after `initAuth`.
 *
 * @param admission - The main listener's shared terminal state.
 * @param deps - What the route groups read, when the test hands them any.
 * @returns The listener.
 */
export function composedListener(
  admission: MainRequestAdmission,
  deps?: HonoApiDeps
): RequestListener {
  return frontDoorListener(composeFrontDoor(admission, deps));
}

/**
 * Route-group deps with a registry holding the turn controls (stop, stop a
 * task, read the queue), which the capability mount serves (DOR-4978).
 *
 * @param deps - The rest of what the route groups read.
 * @returns The deps, with `capabilities` set.
 */
export function withTurnControls(deps: HonoApiDeps = {}): HonoApiDeps {
  return { ...deps, capabilities: composeRegistry([turnControlDomain], { logger: noopLogger }) };
}

/**
 * Route-group deps with a registry holding the crash-report intake
 * (`POST /api/errors`), which the capability mount serves (DOR-4978).
 *
 * @param capture - Stands in for scrubbing and sending one report.
 * @param deps - The rest of what the route groups read.
 * @returns The deps, with `capabilities` set.
 */
export function withCrashReports(
  capture: ClientErrorDeps['capture'],
  deps: HonoApiDeps = {}
): HonoApiDeps {
  return {
    ...deps,
    capabilities: composeRegistry([clientErrorDomain], {
      logger: noopLogger,
      clientErrorDeps: { capture },
    }),
  };
}

/**
 * Route-group deps with a registry holding `read-cursors.advance`, which the
 * capability mount serves on `PUT /api/read-cursors/{kind}/{id}` (DOR-4978),
 * over the stores the server's singletons hold.
 *
 * @param deps - The rest of what the route groups read.
 * @returns The deps, with `capabilities` set.
 */
export function withReadState(deps: HonoApiDeps = {}): HonoApiDeps {
  return {
    ...deps,
    capabilities: composeRegistry([readStateDoorDomain], { logger: noopLogger, readStateDoorDeps }),
  };
}
