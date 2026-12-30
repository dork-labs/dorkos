/**
 * Linking this computer, as an agent computer, to a Mac home through a pipe
 * (spec `space-computer-contract` §4.6, §4.7 and §11, step W6, DOR-5170): an
 * SSH forward the Mac opened to this computer's loopback, or, inside the local
 * sealed computer's VM, the host's address.
 *
 * The pipe is plain `http`, so nothing on it proves who answers. Another user
 * of this computer could hold the forward's loopback port while the forward is
 * down, answer with its own key and keep the code. So the link is bound out of
 * band at both ends (Security's M2): the Mac minted the code for this
 * computer's own key, and this computer is handed the Mac's key with the code,
 * on the same exec channel, never a command line, the environment or a file.
 * It pins nothing unless the signed answer comes from exactly that key, names
 * this computer an agent computer, the pipe it was handed and the Mac's dial
 * path. Nothing here calls a hosted service.
 *
 * @module services/core/session-relay/link/link-over-pipe
 */
import { randomBytes } from 'node:crypto';
import { RelayPinnedHubKeySchema } from '@dorkos/shared/session-relay';
import {
  RelayLinkComputerNameSchema,
  normalizeRelayLinkCode,
} from '@dorkos/shared/session-relay-link';
import {
  RELAY_MAC_DIAL_PATH,
  RELAY_MAC_LINK_PATH,
  homeOriginAllowed,
  type RelayLinkRequestV2,
} from '@dorkos/shared/wire/link';
import { resolveDorkHome } from '../../../../lib/dork-home.js';
import { logger } from '../../../../lib/logger.js';
import { folderTakesHome } from './folder-home.js';
import { signRelayLinkRequest, verifyRelayLinkResponse } from '../link-signature.js';
import { computerSigningKey, readRelayPin, writeRelayPin, type RelayPin } from '../pin-store.js';
import {
  localComputerId,
  readAnswer,
  relaySecretHash,
  sendLinkRequest,
  type LinkToHubDeps,
  type LinkToHubResult,
} from '../relay-link.js';

/**
 * What the Mac hands this computer, on the exec channel's standard input: the
 * code, the origin to reach the Mac at, the pipe it is, and the Mac's public key.
 */
export interface PipeLinkTicket {
  /** The one-time code the Mac's owner minted for this pipe and this computer's key. */
  code: string;
  /** The Mac as this computer reaches it: its loopback forward, or the VM's host address. */
  homeOrigin: string;
  /** Which pipe it is. */
  via: 'ssh-forward' | 'local-vm';
  /** The Mac's public key, raw 32 bytes base64url: the only key this link pins. */
  homeKey: string;
}

/**
 * Link this computer to a Mac home through a pipe, and pin it. Never throws.
 * The caller keeps the pin's lock and starts the dial (`linkAgentComputer`).
 *
 * @param ticket - What the Mac handed over.
 * @param computerName - The name to link with.
 * @param deps - Seams for tests: the data folder, the fetch, the clock, the timeout.
 */
export async function linkOverPipe(
  ticket: PipeLinkTicket,
  computerName: string,
  deps: Pick<LinkToHubDeps, 'dorkHome' | 'fetch' | 'now' | 'timeoutMs'> = {}
): Promise<LinkToHubResult> {
  const dorkHome = deps.dorkHome ?? resolveDorkHome();
  const made = {
    role: 'agent-computer',
    linkedVia: ticket.via,
    dialPath: RELAY_MAC_DIAL_PATH,
  } as const;
  // Exactly a loopback forward or the VM's host address, never a name.
  if (!homeOriginAllowed(ticket.homeOrigin, made)) return refused('bad-code');
  if (!RelayPinnedHubKeySchema.safeParse(ticket.homeKey).success) return refused('bad-code');
  const code = normalizeRelayLinkCode(ticket.code);
  if (code === null) return refused('bad-code');
  if (!RelayLinkComputerNameSchema.safeParse(computerName).success) return refused('bad-code');
  if (readRelayPin(dorkHome)) return refused('already-linked');
  // Before the code is sent, so it still works from the right data folder.
  try {
    if (!folderTakesHome(dorkHome, ticket.homeKey)) return refused('folder-has-home');
  } catch (error) {
    logger.warn('[SessionRelay] Could not check whose data folder this is; nothing linked', {
      error: (error as Error).name,
    });
    return refused('hub-unreachable');
  }

  const computerId = localComputerId(dorkHome);
  const relaySecret = randomBytes(32).toString('base64url');
  const request = signRelayLinkRequest<RelayLinkRequestV2>(
    { v: 2, code, computerId, secretHash: relaySecretHash(relaySecret), computerName },
    ticket.homeOrigin,
    computerSigningKey(dorkHome)
  );
  const sent = await sendLinkRequest(`${ticket.homeOrigin}${RELAY_MAC_LINK_PATH}`, request, deps);
  // A Mac home always reads v2: a refusal of it is the Mac's, never an older hub's.
  if (sent.kind === 'older-hub') return refused('hub-refused');
  if (sent.kind === 'refused') return refused(sent.reason);
  const answer = readAnswer(sent.text, 2);
  if (!answer || answer.v !== 2) return refused('hub-unreachable');
  // Signed by the key it hands over, and that key the one handed over out of band.
  if (
    answer.hubKey !== ticket.homeKey ||
    !verifyRelayLinkResponse(answer, request, ticket.homeOrigin)
  ) {
    logger.warn('[SessionRelay] The home’s link answer was not signed by the key handed over');
    return refused('signature-failed');
  }
  if (
    answer.role !== made.role ||
    answer.linkedVia !== made.linkedVia ||
    answer.dialPath !== made.dialPath
  ) {
    logger.warn('[SessionRelay] The home’s answer names another pipe or role; nothing pinned');
    return refused('hub-refused');
  }

  const pin: RelayPin = {
    v: 3,
    role: answer.role,
    dialPath: answer.dialPath,
    linkedVia: answer.linkedVia,
    computerId,
    hubOrigin: ticket.homeOrigin,
    hubKey: answer.hubKey,
    relaySecret,
    pinnedAt: (deps.now ?? (() => new Date()))().toISOString(),
    computerName,
    level: 'chat',
    paused: false,
  };
  try {
    await writeRelayPin(pin, dorkHome);
  } catch (error) {
    logger.warn('[SessionRelay] The link could not be saved', { error: (error as Error).name });
    return refused('hub-unreachable');
  }
  return { ok: true, pin };
}

function refused(reason: Extract<LinkToHubResult, { ok: false }>['reason']): LinkToHubResult {
  return { ok: false, reason };
}
