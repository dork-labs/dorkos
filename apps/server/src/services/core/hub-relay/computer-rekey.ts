/**
 * A linked computer re-keys after its hub signed everyone out
 * (`hub/hub-sessions-end.ts`). Its relay secret stopped working, and its dial
 * is refused with its own answer (409, `relay-endpoint.ts`). It gets a new
 * secret by proving it holds the private half of the key the hub pinned when
 * it linked. No link code and no read from DorkOS Cloud take part.
 *
 * Two requests (wire in `@dorkos/shared/wire/rekey`), both sent by
 * DorkOS on the computer, never a browser, with no sign-in:
 *
 * 1. **A challenge** (`POST` `RELAY_REKEY_CHALLENGE_PATH`): good for
 *    {@link REKEY_CHALLENGE_TTL_MS} and for one try. It is stateless: its
 *    expiry, a random part, and a MAC over both and the computer id, under a
 *    key only this process holds ({@link RekeyChallengeBook}). So minting one stores
 *    nothing and replaces nothing: asking for challenges, however often,
 *    never takes away the one a computer is about to use. Any id gets one,
 *    so the answer says nothing about which computers must re-key.
 * 2. **The re-key** (`POST` `RELAY_REKEY_PATH`): the hash of a new relay
 *    secret the computer picked, and its Ed25519 signature over the
 *    challenge, the hub's origin, its computer id and that hash
 *    (`rekeyTranscript`). A challenge this hub minted for this id is spent by
 *    its first try, whatever the try carries, so a request replayed is
 *    refused. A good signature by the pinned key makes that hash the
 *    computer's; the secret itself never travels. The same re-key sent again
 *    with a fresh challenge, after its answer was lost, is answered yes
 *    again, so a lost answer never costs the link.
 *
 * Only a computer the sign-out marked can re-key. One linked at or after the
 * exposure began was forgotten instead, and an unknown id, an unmarked
 * computer, a wrong, expired or spent challenge and a bad signature all get
 * the same answer (401, `rekey_refused`): its owner links it again.
 *
 * @module services/core/hub-relay/computer-rekey
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { rekeyTranscript, type RekeyRequest } from '@dorkos/shared/wire/rekey';
import { readLinkedComputersChecked, rekeyLinkedComputer } from './computer-store.js';

/**
 * How long a challenge works.
 *
 * @internal Exported for testing.
 */
export const REKEY_CHALLENGE_TTL_MS = 60_000;

/** Bytes of a challenge: a 6-byte expiry (seconds), 10 random bytes, 16 bytes of MAC. */
const EXPIRY_BYTES = 6;
const NONCE_BYTES = 10;
const MAC_BYTES = 16;

/**
 * Most spent challenges remembered. Past it a new try is turned away as
 * "busy, try again" (503), never as a refused re-key, so a book filled on
 * purpose delays computers rather than making them give up.
 *
 * @internal Exported for testing.
 */
export const REKEY_SPENT_MAX = 10_000;

/**
 * A hub's re-key challenges: minted with no state, spent once each.
 *
 * @internal Exported for testing.
 */
export class RekeyChallengeBook {
  private readonly key = randomBytes(32);
  /** Spent challenges, until they would have expired anyway. */
  private readonly spent = new Map<string, number>();

  /**
   * Start with no spent challenges.
   *
   * @param now - The clock; injectable for tests.
   */
  constructor(private readonly now: () => number = Date.now) {}

  private mac(computerId: string, head: Buffer): Buffer {
    return createHmac('sha256', this.key)
      .update('dorkos-relay-rekey-challenge-v1\n')
      .update(head)
      .update(computerId, 'utf8')
      .digest()
      .subarray(0, MAC_BYTES);
  }

  /**
   * Mint a challenge for one computer. Stores nothing.
   *
   * @param computerId - The computer asking.
   */
  mint(computerId: string): { challenge: string; expiresAt: number } {
    const expiresAt = this.now() + REKEY_CHALLENGE_TTL_MS;
    const expiry = Buffer.alloc(EXPIRY_BYTES);
    expiry.writeUIntBE(Math.ceil(expiresAt / 1000), 0, EXPIRY_BYTES);
    // Random too, so no two are alike: spending one never spends another's.
    const head = Buffer.concat([expiry, randomBytes(NONCE_BYTES)]);
    const challenge = Buffer.concat([head, this.mac(computerId, head)]);
    return { challenge: challenge.toString('base64url'), expiresAt };
  }

  /**
   * Spend a challenge: `ok` when this hub minted `offered` for this computer,
   * it has not expired, and it was not spent before; it is spent now, whatever
   * the try carries. `full` when too many are spent to remember one more.
   *
   * @param computerId - The computer re-keying.
   * @param offered - The challenge its request carries.
   */
  consume(computerId: string, offered: string): 'ok' | 'invalid' | 'full' {
    const now = this.now();
    for (const [challenge, until] of this.spent) {
      if (until <= now) this.spent.delete(challenge);
    }
    const bytes = Buffer.from(offered, 'base64url');
    const headBytes = EXPIRY_BYTES + NONCE_BYTES;
    if (bytes.length !== headBytes + MAC_BYTES) return 'invalid';
    const head = bytes.subarray(0, headBytes);
    const until = head.readUIntBE(0, EXPIRY_BYTES) * 1000;
    if (!timingSafeEqual(bytes.subarray(headBytes), this.mac(computerId, head))) return 'invalid';
    if (until <= now || this.spent.has(offered)) return 'invalid';
    if (this.spent.size >= REKEY_SPENT_MAX) return 'full';
    this.spent.set(offered, until);
    return 'ok';
  }
}

/** The live hub's challenges. */
const hubRekeyChallenges = new RekeyChallengeBook();

/** What a re-key answer reads and writes, injectable for tests. */
export interface RekeyDeps {
  /** The origin this hub serves, or `null` when it does not serve. */
  servingOrigin: () => string | null;
  /** The challenges. */
  challenges: RekeyChallengeBook;
  /**
   * The pinned key of a computer that may re-key to `secretHash`: one the
   * sign-out marked, or one that already holds exactly that hash (the same
   * re-key sent again after its answer was lost). `null` for any other.
   */
  pinnedKeyToRekey: (computerId: string, secretHash: string) => string | null;
  /** Store the new secret's hash; `false` when the computer can no longer re-key. */
  rekey: (computerId: string, secretHash: string) => Promise<boolean>;
  /**
   * Whether `signature` over `data()` is by the raw Ed25519 key, `false` on
   * anything malformed (`session-relay/link-signature.ts` `verifyByRawKey`).
   */
  verify: (data: () => Uint8Array, rawKey: string, signature: string) => boolean;
}

/**
 * The live hub's re-key dependencies.
 *
 * @param servingOrigin - The origin the hub serves.
 * @param verify - The Ed25519 check by a raw key.
 */
export function liveRekeyDeps(
  servingOrigin: () => string | null,
  verify: RekeyDeps['verify']
): RekeyDeps {
  return {
    servingOrigin,
    verify,
    challenges: hubRekeyChallenges,
    pinnedKeyToRekey: (computerId, secretHash) => {
      const read = readLinkedComputersChecked();
      if (!read.ok) return null;
      const row = read.rows.find((c) => c.computerId === computerId);
      return row && (row.rekeyNeeded || row.secretHash === secretHash) ? row.computerKey : null;
    },
    rekey: (computerId, secretHash) => rekeyLinkedComputer(computerId, secretHash),
  };
}

/** How a re-key request came out. */
export type RekeyOutcome =
  | { kind: 'ok' }
  | { kind: 'refused' }
  /** Not serving, or too busy to take one more try now: the computer tries again. */
  | { kind: 'not-serving' }
  | { kind: 'busy' };

/**
 * Check a signed re-key and, when it holds, keep the hash of the secret the
 * computer picked. The challenge is spent first, so a replay of this request
 * is refused; the same re-key with a fresh challenge is answered again.
 *
 * @param request - The parsed request.
 * @param deps - See {@link RekeyDeps}.
 */
export async function answerRekey(request: RekeyRequest, deps: RekeyDeps): Promise<RekeyOutcome> {
  const hubOrigin = deps.servingOrigin();
  if (!hubOrigin) return { kind: 'not-serving' };
  const spent = deps.challenges.consume(request.computerId, request.challenge);
  if (spent === 'full') return { kind: 'busy' };
  const pinnedKey = deps.pinnedKeyToRekey(request.computerId, request.secretHash);
  if (spent !== 'ok' || !pinnedKey) return { kind: 'refused' };
  const signed = deps.verify(
    () => rekeyTranscript({ ...request, hubOrigin }),
    pinnedKey,
    request.signature
  );
  if (!signed) return { kind: 'refused' };
  if (!(await deps.rekey(request.computerId, request.secretHash))) return { kind: 'refused' };
  return { kind: 'ok' };
}
