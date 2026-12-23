/**
 * The hub's end of the session relay (B1, DOR-2944): the linked computers it
 * serves, the `/api/relay/computer` endpoint they dial, and their live
 * connections, which the relayed chat view looks up by computer id.
 *
 * Only a serving hub answers the endpoint, and only once the hub's signing key
 * is wired in through {@link setHubRelaySigner}.
 *
 * @module services/core/hub-relay
 */
import { resolveDorkHome } from '../../../lib/dork-home.js';
import {
  storeLinkedComputer,
  unlinkComputer,
  type LinkComputerInput,
  type LinkedComputer,
} from './computer-store.js';
import {
  computerConnection,
  dropComputerConnection,
  onConnectionPromoted,
} from './hub-relay-registry.js';
import { HubViewerTracker } from './viewer-tracker.js';
import { forwardingRuntimes } from './forwarding-runtime/index.js';

export {
  HUB_RELAY_MAX_COMPUTERS,
  LinkedComputerKeyMismatchError,
  LinkCodeVoidedError,
  LinkedComputerRefusedError,
  LinkedComputerRoleMismatchError,
  LinkedComputersUnreadableError,
  readLinkedComputers,
  readLinkedComputersChecked,
  relaySecretHash,
  setLinkedComputerHostId,
  type CheckedLinkedComputers,
  type LinkComputerInput,
  type LinkedComputer,
} from './computer-store.js';
export {
  RELAY_BAD_ANSWER,
  RELAY_COMPUTER_OFFLINE,
  RELAY_HUB_BUSY,
  RELAY_REQUEST_TOO_LARGE,
  RELAY_TIMED_OUT,
} from './relay-call-errors.js';
export {
  type HubComputerConnection,
  type HubRelaySigner,
  type RelayCallRequest,
  type RelayCallResult,
  type RelayStreamFrame,
} from './computer-connection.js';
export { browserDevice, browserDeviceSetCookie, mintBrowserDeviceId } from './browser-device.js';
export { setRulesCopySigner } from './rules-copy/rules-signer.js';
export { closeAllComputerConnections, computerConnection } from './hub-relay-registry.js';
export { homeComputers, type ComputerRecordPort } from './computer-status/home-computers.js';
export {
  acceptLive,
  authorizeComputerDial,
  computerRelaySocketServer,
  hubLinkSigner,
  hubRelayComputerRoute,
  liveServingOrigin,
  setHubRelaySigner,
  setRemoteComputersExperiment,
  type HubRelayEndpointDeps,
} from './relay-endpoint.js';
/**
 * The hub's link signer shape, for the hub-relay tests that sign a link.
 *
 * @internal Exported for testing.
 */
export type { HubLinkSigner } from './relay-endpoint.js';
export type { LinkAnswer, LinkAnswerDeps } from './link-answer-types.js';
export { PipeTakenError } from './link-answer-types.js';
export {
  HUB_LINK_FAILURE_WINDOW_MS,
  HUB_LINK_MAX_FAILURES,
  HUB_LINK_MAX_OUTSTANDING,
  LinkCodeBook,
  hubLinkCodes,
  type LinkCodePipe,
  type LinkCodeRedemption,
  type MintedLinkCode,
  type RedeemedLinkCode,
} from './link-codes.js';

export {
  ComputerWaker,
  HUB_RELAY_WAKE_DEBOUNCE_MS,
  hubComputerWaker,
  setHubRelayWaker,
  type HubRelayWake,
} from './computer-waker.js';
export { HubViewerTracker, type ViewerCountTarget } from './viewer-tracker.js';
export { forwardingRuntimes } from './forwarding-runtime/index.js';

/**
 * The hub's open chat streams per computer. Each computer's live connection is
 * told its count whenever it changes, and the moment the connection proves
 * itself.
 */
export const hubViewers = new HubViewerTracker({ lookup: computerConnection });
onConnectionPromoted((connection) => hubViewers.connected(connection));

/**
 * Link a computer (step B3), or link it again with a new secret under the same
 * key. A live connection it had was proved with the old secret, so it is
 * closed and the computer redials with the new one. An id already linked
 * under another key, or as another role, is refused before anything is
 * written or closed.
 *
 * @param input - The computer's id, secret hash, public key and name, and its role from the code.
 * @param dorkHome - The data folder; defaults to the live one.
 * @param codeStillGood - Whether the code it was linked with still counts (`computer-store.ts`).
 * @returns The stored record.
 */
export async function linkComputer(
  input: LinkComputerInput,
  dorkHome: string = resolveDorkHome(),
  codeStillGood?: () => boolean
): Promise<LinkedComputer> {
  const { record, replaced } = await storeLinkedComputer(input, dorkHome, codeStillGood);
  if (replaced) dropComputerConnection(input.computerId);
  return record;
}

/**
 * Forget a linked computer and close any connection it has open, so its
 * secret stops working at once rather than at its next dial.
 *
 * @param computerId - The computer to unlink.
 * @param dorkHome - The data folder; defaults to the live one.
 * @returns Whether it was linked.
 */
export async function forgetLinkedComputer(
  computerId: string,
  dorkHome: string = resolveDorkHome()
): Promise<boolean> {
  const was = await unlinkComputer(computerId, dorkHome);
  dropComputerConnection(computerId);
  forwardingRuntimes.forget(computerId);
  return was;
}
