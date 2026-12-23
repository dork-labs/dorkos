/**
 * A hub's own Ed25519 signing key (DOR-2934, for the session relay, B1/B2).
 *
 * A person's Mac pins this key when it pairs with their hub, and the hub
 * signs each relay handshake with it, so the Mac knows it is talking to its
 * own hub and not to anything that sits between them, Cloud included.
 *
 * - **Made once**, just before the hub pins its first owner: never while
 *   pooled, so a hub nobody owns holds no key. It is never replaced after
 *   that, not even when the file is lost: a new key would break every Mac
 *   that pinned the old one, so such a hub refuses instead
 *   (`hub-assignment-sync.ts`).
 * - **Signs only while the hub serves**: an ended or refused hub signs
 *   nothing.
 * - **The private half** stays in `<dorkHome>/hub-signing-key.pem`, readable
 *   by this user only, written atomically. Never in the environment or the
 *   config, never logged, never sent anywhere.
 * - **The public half**, base64url of the raw 32 bytes, goes to Cloud with
 *   each confirmation, so Cloud can hand it to a Mac at pairing.
 * - **It signs only what its label list names** (`@dorkos/shared/wire/rules`):
 *   relay transcripts and, from W10, rules copies. Data whose first line is
 *   not exactly one listed label line is refused, so a signature over one kind
 *   means nothing as another, nor anywhere else.
 *
 * **A Mac that is a home** for other computers (spec `space-computer-contract`
 * §4.6, step W6) makes the same key, in the same file, when its owner mints
 * its first agent-computer link code (`services/core/mac-home/`), and loads it
 * at boot when the file is there. Its readers then answer on that Mac. A
 * person's own computer that has never minted such a code has no key, and
 * both readers throw there.
 *
 * **Every making and first load is told** to the one listener startup sets
 * ({@link setHubKeyAudit}, the audit trail), with the key's fingerprint
 * ({@link hubKeyFingerprint}) and never the key, so the owner can see when a
 * new key appeared or a copied one was picked up.
 *
 * @module services/core/hub/hub-signing-key
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from 'node:crypto';

import {
  AGENT_RULES_LABEL_LINE,
  HOME_KEY_LABEL_LINES,
  SESSION_RELAY_LABEL_LINE,
  homeKeyLabelLine,
} from '@dorkos/shared/wire/rules';

import { logger } from '../../../lib/logger.js';
import { currentServerRole } from '../../../lib/server-role.js';
import { hubServingState } from './hub-serving.js';

/** The file the private half lives in, under the data directory. */
export const HUB_SIGNING_KEY_FILE = 'hub-signing-key.pem';

/**
 * The exact label lines this key signs under (spec `space-computer-contract`
 * §5.6): data must start with one of them, whole.
 */
export const HUB_KEY_SIGNS_ONLY = HOME_KEY_LABEL_LINES;

/** The loaded key: its private half, and its public half as Cloud and a Mac see it. */
let loaded: { privateKey: KeyObject; publicKey: string } | null = null;

/** Whether this computer loaded or made the key as a Mac home (step W6). */
let macHome = false;

/** What the listener hears: the key was made here, or read from its file for the first time in this process. */
export interface HubKeyAuditEvent {
  readonly event: 'made' | 'loaded';
  /** {@link hubKeyFingerprint} of the key. */
  readonly fingerprint: string;
}

let audit: ((event: HubKeyAuditEvent) => void) | null = null;

/**
 * Tell `listener` each time the key is made or first loaded. Startup sets the
 * audit trail here, before anything loads the key; `null` withdraws it.
 *
 * @param listener - Told each event; a throw is logged, never passed on.
 */
export function setHubKeyAudit(listener: ((event: HubKeyAuditEvent) => void) | null): void {
  audit = listener;
}

/**
 * The key's fingerprint: the first 16 hex characters of the SHA-256 of its
 * public half's raw 32 bytes. It names the key and says nothing of the private half.
 *
 * @param publicKey - The public half, base64url of the raw 32 bytes.
 */
export function hubKeyFingerprint(publicKey: string): string {
  return createHash('sha256')
    .update(Buffer.from(publicKey, 'base64url'))
    .digest('hex')
    .slice(0, 16);
}

/** Tell the listener; a throw is logged by name only. */
function tell(event: HubKeyAuditEvent['event'], publicKey: string): void {
  try {
    audit?.({ event, fingerprint: hubKeyFingerprint(publicKey) });
  } catch (error) {
    logger.warn('[Hub] Could not record the signing key event', { error: (error as Error).name });
  }
}

/** The public half of a private key: base64url of the raw 32 bytes. */
function publicHalf(privateKey: KeyObject): string {
  const jwk = createPublicKey(privateKey).export({ format: 'jwk' });
  if (typeof jwk.x !== 'string') throw new Error('The hub signing key has no public half.');
  return jwk.x;
}

/**
 * Load the hub's key from disk, when there is one. Called at boot, so a hub
 * that restarts signs again before its next confirmation.
 *
 * @param dorkHome - The DorkOS data directory.
 * @returns Whether a key was loaded.
 */
export function loadHubSigningKey(dorkHome: string): boolean {
  let pem: string;
  try {
    pem = fs.readFileSync(path.join(dorkHome, HUB_SIGNING_KEY_FILE), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
  const privateKey = createPrivateKey(pem);
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('The hub signing key file does not hold an Ed25519 key.');
  }
  const first = loaded === null;
  loaded = { privateKey, publicKey: publicHalf(privateKey) };
  if (first) tell('loaded', loaded.publicKey);
  return true;
}

/**
 * The hub's public key, loading it from disk, or making the pair when there is
 * none and `mayCreate`. Called just before the hub confirms an assignment.
 *
 * @param dorkHome - The DorkOS data directory.
 * @param mayCreate - Whether a missing key may be made: only before the hub
 *   pins its first owner.
 * @returns The public key, or `null` when there is none and it may not make one.
 */
export function ensureHubSigningKey(dorkHome: string, mayCreate = true): string | null {
  if (loaded) return loaded.publicKey;
  if (loadHubSigningKey(dorkHome)) return loaded!.publicKey;
  if (!mayCreate) return null;
  const { privateKey } = generateKeyPairSync('ed25519');
  const pem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
  fs.mkdirSync(dorkHome, { recursive: true });
  const file = path.join(dorkHome, HUB_SIGNING_KEY_FILE);
  // A write a crash cut short leaves a partial file behind; it is never used.
  for (const name of fs.readdirSync(dorkHome)) {
    if (name.startsWith(`${HUB_SIGNING_KEY_FILE}.`) && name.endsWith('.tmp')) {
      fs.rmSync(path.join(dorkHome, name), { force: true });
    }
  }
  const partial = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(partial, 'w', 0o600);
  try {
    fs.writeFileSync(fd, pem);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    // A hard link fails if a key is already there, so it is never replaced.
    fs.linkSync(partial, file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    fs.rmSync(partial, { force: true });
    loadHubSigningKey(dorkHome);
    return loaded!.publicKey;
  }
  fs.rmSync(partial, { force: true });
  syncDirectory(dorkHome);
  loaded = { privateKey, publicKey: publicHalf(privateKey) };
  tell('made', loaded.publicKey);
  return loaded.publicKey;
}

/** Flush a directory's entries to disk, so a new file survives a power cut. */
function syncDirectory(dir: string): void {
  const fd = fs.openSync(dir, 'r');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Load a Mac home's key at boot, when its owner made one (step W6). A Mac with
 * no key file stays without one until its owner mints an agent-computer code.
 *
 * @param dorkHome - The DorkOS data directory.
 * @returns Whether a key was loaded.
 */
export function loadMacHomeKey(dorkHome: string): boolean {
  if (currentServerRole() !== 'computer') return false;
  const found = loaded !== null || loadHubSigningKey(dorkHome);
  if (found) macHome = true;
  return found;
}

/**
 * A Mac home's public key, loading it, or making it when there is none and
 * `mayCreate` (step W6): the first agent-computer link code, and only then.
 * Made exactly as a hub's is: one atomic, owner-only write, never replaced.
 *
 * @param dorkHome - The DorkOS data directory.
 * @param mayCreate - Whether a missing key may be made: the caller has checked
 *   that no linked computer pinned a key that is now gone.
 * @returns The public key, or `null` when there is none and it may not make one.
 * @throws On a server that is not a person's own computer.
 */
export function ensureMacHomeKey(dorkHome: string, mayCreate: boolean): string | null {
  if (currentServerRole() !== 'computer') throw new Error('Only a Mac can be a Mac home.');
  const publicKey = ensureHubSigningKey(dorkHome, mayCreate);
  if (publicKey !== null) macHome = true;
  return publicKey;
}

/** The loaded key, or a throw that says why there is none. */
function requireKey(): { privateKey: KeyObject; publicKey: string } {
  if (currentServerRole() === 'computer' && macHome && loaded) return loaded;
  if (currentServerRole() !== 'hub') throw new Error('Only a hub has a hub signing key.');
  if (!loaded) throw new Error('This hub has no signing key yet: it has not confirmed an owner.');
  if (hubServingState().state !== 'serving')
    throw new Error('This hub does not serve anybody now.');
  return loaded;
}

/**
 * The hub's public key: base64url of the raw 32 bytes (43 characters).
 *
 * @throws On a person's own computer that is not a Mac home, on a hub with no key yet, or on a
 *   hub that does not serve anybody now.
 */
export function hubSigningPublicKey(): string {
  return requireKey().publicKey;
}

/**
 * Sign a relay transcript or a rules copy with the hub's key.
 *
 * @param data - The exact bytes; the first line must be one of
 *   {@link HUB_KEY_SIGNS_ONLY}, whole.
 * @returns The 64-byte Ed25519 signature.
 * @throws On a person's own computer that is not a Mac home, on a hub with no key yet, on a hub
 *   that does not serve anybody now, or for data under no listed label.
 */
export function signWithHubKey(data: Uint8Array): Buffer {
  const { privateKey } = requireKey();
  if (homeKeyLabelLine(data) === null) {
    throw new Error('The hub signing key signs only what its label list names.');
  }
  return sign(null, data, privateKey);
}

/**
 * Sign a session relay transcript with the hub's key, and nothing else: the
 * signer the handshake and the link route are given, so neither can sign a
 * rules copy.
 *
 * @param data - The transcript's exact bytes, under the relay's label line.
 * @returns The 64-byte Ed25519 signature.
 * @throws As {@link signWithHubKey} does, or for data that is not a relay transcript.
 */
export function signRelayTranscriptWithHubKey(data: Uint8Array): Buffer {
  if (homeKeyLabelLine(data) !== SESSION_RELAY_LABEL_LINE) {
    throw new Error('The relay signs session relay transcripts only.');
  }
  return signWithHubKey(data);
}

/**
 * Sign a rules copy with the hub's key, and nothing else: the rules signer's
 * one path to the key, so it can never sign a relay transcript.
 *
 * @param data - The copy's exact bytes, under the rules label line.
 * @returns The 64-byte Ed25519 signature.
 * @throws As {@link signWithHubKey} does, or for data that is not a rules copy.
 */
export function signRulesCopyWithHubKey(data: Uint8Array): Buffer {
  if (homeKeyLabelLine(data) !== AGENT_RULES_LABEL_LINE) {
    throw new Error('The rules signer signs rules copies only.');
  }
  return signWithHubKey(data);
}

/**
 * Forget the loaded key. Tests only.
 *
 * @internal
 */
export function resetHubSigningKeyForTests(): void {
  loaded = null;
  macHome = false;
  audit = null;
}
