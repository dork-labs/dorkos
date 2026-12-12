/**
 * This computer's own reads for a route test: the registry the composed app's
 * capability mount reads them from (`HonoApiDeps.capabilities`) and the bar it
 * runs for them, with the running server's readers wired in as boot wires them
 * (DOR-4978).
 *
 * @module http/__tests__/computer-reads-registry
 */
import { noopLogger } from '@dorkos/shared/logger';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { personSessionRequired } from '../../services/core/auth/gate-policy.js';
import type { CapabilityDoorPorts } from '../../routes/capability-dispatch.js';
import type { HonoApiDeps } from '../hono-api.js';
import {
  computerReadsDomains,
  setComputerReader,
} from '../../services/core/runtime-doors/computer-read-capabilities.js';
import { setDebugReader } from '../../services/core/runtime-doors/debug-read-capabilities.js';
import { computerReader } from '../../routes/runtime-settings-reader.js';
import { debugReader, type DebugDeps } from '../../routes/debug.js';

/**
 * Wire the real readers this computer's reads ask, as boot does.
 *
 * @param debug - The live reads the diagnostic reads take; none by default, so each degrades.
 */
export function wireComputerReaders(debug: () => DebugDeps | undefined = () => undefined): void {
  setComputerReader(computerReader());
  setDebugReader(debugReader(debug));
}

/**
 * The account-decision bar's policy as boot hands it to the mount (`core-routes.ts`), for the
 * document metrics (`debug.doc_channel_metrics`): this install is the owner, and login is on
 * when the person's session is required.
 */
export const COMPUTER_READS_PORTS: CapabilityDoorPorts = {
  accountDecision: {
    resolveOwner: () => ({ kind: 'local_install', installationId: 'test-install' }),
    loginEnabled: personSessionRequired,
  },
};

/**
 * The app deps for this computer's reads: their registry, after wiring the real readers, and
 * the bar the mount runs for them.
 *
 * @param debug - The live reads the diagnostic reads take; none by default.
 * @returns The deps, for `composedListener(admission, computerReadsDeps())`.
 */
export function computerReadsDeps(
  debug: () => DebugDeps | undefined = () => undefined
): Pick<HonoApiDeps, 'capabilities' | 'capabilityPorts'> {
  wireComputerReaders(debug);
  return {
    capabilities: composeRegistry([...computerReadsDomains], { logger: noopLogger }),
    capabilityPorts: COMPUTER_READS_PORTS,
  };
}
