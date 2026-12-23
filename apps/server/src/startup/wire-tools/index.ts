/**
 * Boot's half of DorkOS tools over the wire (spec `space-computer-contract`
 * §5.3, step W12): register the home's tools server where the channel hands
 * `tools.list` and `tools.call`.
 *
 * @module startup/wire-tools
 */
import { setWireToolsServer } from '../../services/core/hub-relay/tools-receiver/index.js';
import {
  liveKitSenderDeps,
  sendKitCall,
} from '../../services/core/hub-relay/kit-sender/kit-sender.js';
import { RELAY_COMPUTER_OFFLINE } from '../../services/core/hub-relay/relay-call-errors.js';
import { isKitTool } from '../steps/capability-wiring/kit-wiring.js';
import { wireComputerReads } from '../space-computers.js';
import type { SendKitCall } from './kit-forwarding.js';
import { createWireToolsServer, type WireToolsWiring } from './wire-tools-server.js';

export type { WireToolsWiring } from './wire-tools-server.js';

/**
 * Register the tools server. Boot calls this once; the registry and Mesh are read at each call.
 * Only the computer-side kit tools go out as `kit.call` (W13); home-only kit tools never do.
 *
 * @param wiring - The machine store, and the registry and Mesh, read live.
 */
export function wireToolsStep(wiring: Omit<WireToolsWiring, 'isKitTool' | 'sendKitCall'>): void {
  const computers = wireComputerReads(wiring.db);
  const send: SendKitCall = (hostId, request, signal) => {
    const channel = computers.channelOf(hostId);
    return channel === null
      ? Promise.resolve({ ok: false, error: RELAY_COMPUTER_OFFLINE })
      : sendKitCall(liveKitSenderDeps, channel, request, signal);
  };
  setWireToolsServer(createWireToolsServer({ ...wiring, isKitTool, sendKitCall: send }));
}
