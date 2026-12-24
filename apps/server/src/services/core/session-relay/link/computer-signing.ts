/**
 * Signing with a computer's own long-lived key (spec `space-computer-contract`
 * §5.6). That key signs `finish`, `link-request` and a re-key, and never a
 * rules copy: only the home's key signs one, so bytes under the rules label
 * line are refused here before any signature is made.
 *
 * @module services/core/session-relay/link/computer-signing
 */
import { sign, type KeyObject } from 'node:crypto';
import { AGENT_RULES_LABEL_LINE, homeKeyLabelLine } from '@dorkos/shared/wire/rules';

/**
 * Sign bytes with the computer's own key.
 *
 * @param data - The exact bytes to sign.
 * @param computerKey - The computer's long-lived Ed25519 private key.
 * @returns The 64-byte Ed25519 signature.
 * @throws For bytes under the rules label line: a computer never signs a copy.
 */
export function signAsComputer(data: Uint8Array, computerKey: KeyObject): Buffer {
  if (homeKeyLabelLine(data) === AGENT_RULES_LABEL_LINE) {
    throw new Error("A computer's own key never signs a rules copy.");
  }
  return sign(null, data, computerKey);
}
