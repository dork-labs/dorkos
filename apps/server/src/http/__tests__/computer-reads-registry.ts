/**
 * This computer's own reads for a route test: the registry the composed app's
 * capability mount reads them from (`HonoApiDeps.capabilities`), with the
 * running server's readers wired in as boot wires them (DOR-4978).
 *
 * @module http/__tests__/computer-reads-registry
 */
import { noopLogger } from '@dorkos/shared/logger';
import {
  composeRegistry,
  type CapabilityRegistry,
} from '../../services/core/capabilities/index.js';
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
 * The registry of this computer's reads, after wiring the real readers.
 *
 * @param debug - The live reads the diagnostic reads take; none by default.
 * @returns The registry, for `composedListener(admission, { capabilities })`.
 */
export function computerReadsRegistry(
  debug: () => DebugDeps | undefined = () => undefined
): CapabilityRegistry {
  wireComputerReaders(debug);
  return composeRegistry([...computerReadsDomains], { logger: noopLogger });
}
