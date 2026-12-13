/**
 * Boot's half of DorkOS tools over the wire (spec `space-computer-contract`
 * §5.3, step W12): register the home's tools server where the channel hands
 * `tools.list` and `tools.call`.
 *
 * @module startup/wire-tools
 */
import { setWireToolsServer } from '../../services/core/hub-relay/tools-receiver/index.js';
import { createWireToolsServer, type WireToolsWiring } from './wire-tools-server.js';

export type { WireToolsWiring } from './wire-tools-server.js';

/**
 * Register the tools server. Boot calls this once; the registry and Mesh are read at each call.
 *
 * @param wiring - The machine store, and the registry and Mesh, read live.
 */
export function wireToolsStep(wiring: WireToolsWiring): void {
  setWireToolsServer(createWireToolsServer(wiring));
}
