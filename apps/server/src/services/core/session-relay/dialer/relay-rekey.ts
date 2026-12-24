/**
 * This computer re-keys with its hub after the hub signed everyone out
 * (`@dorkos/shared/wire/rekey`; the hub's half is
 * `hub-relay/computer-rekey.ts`). The hub refuses the old relay secret with
 * its own answer (409); the dialer then calls {@link rekeyWithHubOnce}.
 *
 * 1. This computer picks a new relay secret and keeps it, pending, beside the
 *    pin (`rekey-pending.json`, owner-only) before anything is sent.
 * 2. It asks the pinned hub for a challenge, and signs the challenge, the
 *    hub's origin, its id and the new secret's hash with its own key: the one
 *    the hub pinned when it linked. Only the hash travels.
 * 3. When the hub says yes, the pin takes the new secret and the pending one
 *    is dropped. The next dial uses it.
 *
 * A lost answer never costs the link: the pending secret stays, and the hub
 * says yes again to the same re-key. That is also why a plain refusal (401)
 * of the old secret tries once more when a re-key is pending: the hub may
 * have taken it already. A hub that refuses the re-key itself is not asked
 * again for the same pin; its owner links this computer again.
 *
 * Only the pinned hub's origin is asked, redirects are never followed, an
 * answer is read only up to a few kilobytes, and the pin changes only if it
 * is still the one being re-keyed: a link made meanwhile wins.
 *
 * @module services/core/session-relay/dialer/relay-rekey
 */
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  RELAY_REKEY_CHALLENGE_PATH,
  RELAY_REKEY_PATH,
  RekeyAnswerSchema,
  RekeyChallengeSchema,
  rekeyTranscript,
} from '@dorkos/shared/wire/rekey';
import { resolveDorkHome } from '../../../../lib/dork-home.js';
import { logger } from '../../../../lib/logger.js';
import { signAsComputer } from '../link/computer-signing.js';
import {
  computerSigningKey,
  readRelayPin,
  withRelayPinLock,
  writeRelayPin,
  type RelayPin,
} from '../pin-store.js';

/** How long one re-key request may take. */
const RELAY_REKEY_TIMEOUT_MS = 15_000;

/** The most a hub's answer may be; a re-key answer is a few dozen bytes. */
const MAX_ANSWER_BYTES = 4096;

/** The pending secret's file, beside the pin. */
const PENDING_FILE = path.join('session-relay', 'rekey-pending.json');

/** Why the dialer asks: the hub said re-key (409), or did not know the secret (401). */
export type RelayRekeyCause = 'asked' | 'unknown-secret';

/** What re-keying came to. */
export type RelayRekeyOutcome =
  /** The pin holds the new relay secret. */
  | 'rekeyed'
  /** The hub would not re-key this computer: its owner links it again. */
  | 'refused'
  /** The hub could not be reached, or answered nonsense: the next refusal tries again. */
  | 'unreachable'
  /** Nothing to do: no pin, a refusal with nothing pending, or the pin changed meanwhile. */
  | 'nothing';

/** What a re-key reads and sends with, injectable for tests. */
export interface RelayRekeyDeps {
  /** The data folder; defaults to the live one. */
  dorkHome?: string;
  /** The `fetch` to send with. */
  fetch?: typeof fetch;
}

/** A pending re-key: the pin it is for (by its secret's hash) and the new secret. */
const PendingSchema = z.strictObject({
  computerId: z.string(),
  hubOrigin: z.string(),
  oldSecretHash: z.string(),
  newSecret: z.string().length(43),
});
type Pending = z.infer<typeof PendingSchema>;

/** SHA-256 of a relay secret, base64url: what a hub keeps of it. */
function secretHash(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('base64url');
}

/** The pending re-key for this exact pin, or `null`. */
function readPending(dorkHome: string, pin: RelayPin): Pending | null {
  try {
    const parsed = PendingSchema.safeParse(
      JSON.parse(fs.readFileSync(path.join(dorkHome, PENDING_FILE), 'utf8'))
    );
    if (!parsed.success) return null;
    const p = parsed.data;
    const same =
      p.computerId === pin.computerId &&
      p.hubOrigin === pin.hubOrigin &&
      p.oldSecretHash === secretHash(pin.relaySecret);
    return same ? p : null;
  } catch {
    return null;
  }
}

/** Keep a pending re-key, owner-only, before anything is sent. */
function writePending(dorkHome: string, pending: Pending): void {
  const file = path.join(dorkHome, PENDING_FILE);
  const partial = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(partial, JSON.stringify(pending), { mode: 0o600 });
  fs.renameSync(partial, file);
}

/** Pins whose re-key the hub refused, by the old secret's hash: not asked again. */
const refusedFor = new Set<string>();

/** Read an answer up to the cap, or `null` past it. */
async function readCapped(response: Response): Promise<string | null> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (declared > MAX_ANSWER_BYTES || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    return declared > MAX_ANSWER_BYTES ? null : '';
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_ANSWER_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** POST one body to the hub and read its answer, or say why not. */
async function post<T>(
  url: string,
  body: unknown,
  schema: z.ZodType<T>,
  deps: RelayRekeyDeps
): Promise<{ kind: 'ok'; value: T } | { kind: 'refused' | 'unreachable' }> {
  let response: Response;
  try {
    response = await (deps.fetch ?? fetch)(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      // Never follow a redirect: the request is for the pinned origin only.
      redirect: 'manual',
      signal: AbortSignal.timeout(RELAY_REKEY_TIMEOUT_MS),
    });
  } catch {
    return { kind: 'unreachable' };
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    return { kind: response.status === 401 ? 'refused' : 'unreachable' };
  }
  const text = await readCapped(response).catch(() => null);
  if (text === null) return { kind: 'unreachable' };
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? { kind: 'ok', value: parsed.data } : { kind: 'unreachable' };
  } catch {
    return { kind: 'unreachable' };
  }
}

/**
 * Re-key this computer with its pinned hub, as the module doc says. Never
 * throws.
 *
 * @param cause - Why the dialer asks.
 * @param deps - Override for tests.
 * @internal Exported for testing.
 */
export async function rekeyWithHub(
  cause: RelayRekeyCause,
  deps: RelayRekeyDeps = {}
): Promise<RelayRekeyOutcome> {
  const dorkHome = deps.dorkHome ?? resolveDorkHome();
  try {
    const pin = readRelayPin(dorkHome);
    if (!pin) return 'nothing';
    const oldSecretHash = secretHash(pin.relaySecret);
    if (refusedFor.has(oldSecretHash)) return 'refused';
    let pending = readPending(dorkHome, pin);
    // A plain refusal only matters when a re-key may already have landed.
    if (!pending && cause === 'unknown-secret') return 'nothing';
    if (!pending) {
      const fresh: Pending = {
        computerId: pin.computerId,
        hubOrigin: pin.hubOrigin,
        oldSecretHash,
        newSecret: randomBytes(32).toString('base64url'),
      };
      writePending(dorkHome, fresh);
      pending = fresh;
    }
    const challenge = await post(
      `${pin.hubOrigin}${RELAY_REKEY_CHALLENGE_PATH}`,
      { v: 1, computerId: pin.computerId },
      RekeyChallengeSchema,
      deps
    );
    if (challenge.kind !== 'ok') return challenge.kind;
    const newHash = secretHash(pending.newSecret);
    const transcript = rekeyTranscript({
      challenge: challenge.value.challenge,
      hubOrigin: pin.hubOrigin,
      computerId: pin.computerId,
      secretHash: newHash,
    });
    const answer = await post(
      `${pin.hubOrigin}${RELAY_REKEY_PATH}`,
      {
        v: 1,
        computerId: pin.computerId,
        challenge: challenge.value.challenge,
        secretHash: newHash,
        signature: signAsComputer(transcript, computerSigningKey(dorkHome)).toString('base64url'),
      },
      RekeyAnswerSchema,
      deps
    );
    if (answer.kind === 'refused') {
      refusedFor.add(oldSecretHash);
      logger.warn('[SessionRelay] The hub would not re-key this computer; link it again');
      return 'refused';
    }
    if (answer.kind !== 'ok') return answer.kind;
    const newSecret = pending.newSecret;
    return await withRelayPinLock(async () => {
      const current = readRelayPin(dorkHome);
      if (!current || secretHash(current.relaySecret) !== oldSecretHash) return 'nothing' as const;
      if (current.computerId !== pin.computerId || current.hubOrigin !== pin.hubOrigin) {
        return 'nothing' as const;
      }
      await writeRelayPin({ ...current, relaySecret: newSecret }, dorkHome);
      fs.rmSync(path.join(dorkHome, PENDING_FILE), { force: true });
      logger.info('[SessionRelay] Re-keyed with the hub after it signed everyone out');
      return 'rekeyed' as const;
    });
  } catch (error) {
    logger.warn('[SessionRelay] Re-keying with the hub failed', {
      error: error instanceof Error ? error.name : 'unknown',
    });
    return 'unreachable';
  }
}

/** The re-key running now, so refusals that arrive together start one. */
let running: Promise<RelayRekeyOutcome> | null = null;

/**
 * Re-key once at a time: a call while one runs waits on that one. Never
 * throws.
 *
 * @param cause - Why the dialer asks.
 * @param deps - Override for tests.
 */
export function rekeyWithHubOnce(
  cause: RelayRekeyCause,
  deps: RelayRekeyDeps = {}
): Promise<RelayRekeyOutcome> {
  running ??= rekeyWithHub(cause, deps).finally(() => {
    running = null;
  });
  return running;
}

/**
 * Forget which pins the hub refused to re-key.
 *
 * @internal Tests only.
 */
export function resetRelayRekeyForTests(): void {
  refusedFor.clear();
  running = null;
}
