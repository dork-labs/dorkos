/**
 * The one-time codes a hub's owner links a computer with (step B3, DOR-2946).
 *
 * - **Minted only by the owner**, from their signed-in browser
 *   (`POST /api/hub/computers/link-code`): 16 characters of Crockford base32,
 *   80 bits.
 * - **Single use, for ten minutes**, and kept only as a SHA-256 in memory: a
 *   restart voids every outstanding code, which costs the owner one click.
 * - **At most {@link HUB_LINK_MAX_OUTSTANDING} at once**: minting another
 *   drops the oldest, so the owner is never locked out of minting.
 * - **Slowed on failures, as a backstop**: past {@link HUB_LINK_MAX_FAILURES}
 *   wrong codes in ten minutes, every redemption is refused until the window
 *   passes. The cap is global, never per address, because every computer
 *   reaches a hub through the same front door. Guessing an 80-bit, single-use,
 *   ten-minute code is not feasible anyway, so the cap is high, and **minting a
 *   code clears it**: someone sending wrong codes can delay the owner by one
 *   click, never block linking.
 *
 * **A Mac home's code is bound to its pipe** (spec `space-computer-contract`
 * §4.6, step W6): it names the pipe it was minted for and the far computer's
 * key, handed over out of band. It is redeemed only through that pipe: through
 * any other it simply does not match, so a wrong pipe is a wrong code (counted,
 * and nothing spent). A hub's codes name no pipe and match only where no pipe
 * is named.
 *
 * A code also remembers who minted it, so the link it is redeemed for is
 * recorded as theirs, and **what it makes the computer** (spec
 * `space-computer-contract` §4.2 and §8, steps W2 and W5): every minter names a
 * {@link LinkCodeTarget}, with no default, its role follows from one fixed
 * table, and the home's record of the computer takes both from the code, never
 * from what the computer sends. No code makes the home's own record.
 *
 * @module services/core/hub-relay/link-codes
 */
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import {
  RELAY_LINK_CODE_ALPHABET,
  RELAY_LINK_CODE_LENGTH,
  RELAY_LINK_CODE_TTL_MS,
  normalizeRelayLinkCode,
} from '@dorkos/shared/session-relay-link';
import {
  LinkCodeTargetSchema,
  ROLE_OF_LINK_CODE,
  type LinkCodeTarget,
} from '@dorkos/shared/space-computers';
import type { ComputerRole } from '@dorkos/shared/wire/link';

/** Most codes outstanding at once. */
export const HUB_LINK_MAX_OUTSTANDING = 3;

/** Wrong codes allowed in one {@link HUB_LINK_FAILURE_WINDOW_MS}, from anywhere. */
export const HUB_LINK_MAX_FAILURES = 100;

/** The window wrong codes are counted over. */
export const HUB_LINK_FAILURE_WINDOW_MS = 10 * 60 * 1000;

/** A freshly minted code: the only time the code itself exists outside a hash. */
export interface MintedLinkCode {
  /** The canonical 16 characters. */
  code: string;
  /** When it stops working (epoch ms). */
  expiresAt: number;
}

/** The pipe a Mac home's code is bound to, and the far computer's key it expects. */
export interface LinkCodePipe {
  /** The pipe's id, as its listener names it; never read from a request. */
  readonly pipeId: string;
  /** The far computer's public key, raw 32 bytes base64url, handed over with the code. */
  readonly farKey: string;
}

/** Marks a redemption only {@link LinkCodeBook.consume} made. */
declare const REDEEMED: unique symbol;

/**
 * A spent code, as only {@link LinkCodeBook.consume} makes one: who minted it,
 * what it makes the computer, and the role that follows. The record's writer
 * takes this value and nothing assembled by hand.
 */
export interface RedeemedLinkCode {
  readonly ok: true;
  readonly mintedBy: AuditActor | undefined;
  readonly target: LinkCodeTarget;
  readonly role: ComputerRole;
  /** The pipe it was minted for, on a Mac home; absent on a hub. */
  readonly pipe?: LinkCodePipe;
  /**
   * Whether the code still counts: `false` once {@link LinkCodeBook.voidAll}
   * ran after it was spent, so a link still in flight when the hub signed
   * everyone out is refused where it is written (`computer-store.ts`).
   */
  readonly stillGood: () => boolean;
  readonly [REDEEMED]: true;
}

/** What redeeming a code came to. */
export type LinkCodeRedemption =
  | RedeemedLinkCode
  /** Wrong, expired or already used: one answer for all three. */
  | { ok: false; reason: 'invalid' }
  /** Too many wrong codes lately, from anywhere. */
  | { ok: false; reason: 'throttled' };

interface Outstanding {
  hash: Buffer;
  expiresAt: number;
  mintedBy: AuditActor | undefined;
  target: LinkCodeTarget;
  pipe: LinkCodePipe | undefined;
}

function hashOf(code: string): Buffer {
  return createHash('sha256').update(code, 'utf8').digest();
}

/** A hub's outstanding link codes and its recent failures, in memory. */
export class LinkCodeBook {
  private outstanding: Outstanding[] = [];
  private failures: number[] = [];
  /** Raised by every {@link LinkCodeBook.voidAll}. */
  private generation = 0;

  /**
   * Start with no codes and no failures.
   *
   * @param now - The clock; injectable for tests.
   */
  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Mint a code, dropping the oldest outstanding one past the cap, and clear
   * the failure count: the owner asking for a code is never held back by
   * someone else's wrong ones.
   *
   * @param target - What the computer that redeems it becomes; never the home's own record.
   * @param mintedBy - Who asked for it, to record the link as theirs.
   * @param pipe - On a Mac home, the pipe it is bound to and the far key it expects.
   */
  mint(target: LinkCodeTarget, mintedBy?: AuditActor, pipe?: LinkCodePipe): MintedLinkCode {
    // Checked whole, so a cast or a value from elsewhere can't name another kind.
    const checked = LinkCodeTargetSchema.parse(target);
    const now = this.now();
    let code = '';
    for (let i = 0; i < RELAY_LINK_CODE_LENGTH; i++) {
      code += RELAY_LINK_CODE_ALPHABET[randomInt(RELAY_LINK_CODE_ALPHABET.length)];
    }
    const expiresAt = now + RELAY_LINK_CODE_TTL_MS;
    this.failures = [];
    this.outstanding = [
      ...this.live(now).slice(-(HUB_LINK_MAX_OUTSTANDING - 1)),
      {
        hash: hashOf(code),
        expiresAt,
        mintedBy,
        target: checked,
        pipe: pipe ? { pipeId: pipe.pipeId, farKey: pipe.farKey } : undefined,
      },
    ];
    return { code, expiresAt };
  }

  /**
   * Redeem a code: on success it is spent. Compares hashes in constant time
   * and walks every outstanding code, so how long it takes says nothing about
   * which one, or how much of one, matched.
   *
   * @param input - The code as the request carried it.
   * @param pipeId - The pipe the request came through, from its listener; none on a hub.
   */
  consume(input: string, pipeId?: string): LinkCodeRedemption {
    const now = this.now();
    if (this.recentFailures(now) >= HUB_LINK_MAX_FAILURES)
      return { ok: false, reason: 'throttled' };
    const code = normalizeRelayLinkCode(input);
    const offered = hashOf(code ?? '');
    let found: Outstanding | null = null;
    for (const entry of this.live(now)) {
      const samePipe = entry.pipe?.pipeId === pipeId;
      if (timingSafeEqual(entry.hash, offered) && samePipe && code !== null && !found) {
        found = entry;
      }
    }
    if (!found) {
      this.failures.push(now);
      return { ok: false, reason: 'invalid' };
    }
    this.outstanding = this.outstanding.filter((entry) => entry !== found);
    const spentIn = this.generation;
    return {
      stillGood: () => this.generation === spentIn,
      ok: true,
      mintedBy: found.mintedBy,
      target: found.target,
      role: ROLE_OF_LINK_CODE[found.target.kind],
      ...(found.pipe ? { pipe: found.pipe } : {}),
    } as RedeemedLinkCode;
  }

  /**
   * Whether a code minted for this pipe is outstanding: a Mac's link route
   * answers 404 on a pipe with none.
   *
   * @param pipeId - The pipe, from its listener.
   */
  outstandingFor(pipeId: string): boolean {
    return this.live(this.now()).some((entry) => entry.pipe?.pipeId === pipeId);
  }

  /**
   * Void every outstanding code, for "sign everyone out"
   * (`hub/hub-sessions-end.ts`), and every code spent by a link not yet
   * written (`RedeemedLinkCode.stillGood`).
   *
   * @returns How many live codes it voided.
   */
  voidAll(): number {
    const voided = this.live(this.now()).length;
    this.outstanding = [];
    this.generation += 1;
    return voided;
  }

  /** The codes that have not expired, dropping the rest. */
  private live(now: number): Outstanding[] {
    this.outstanding = this.outstanding.filter((entry) => entry.expiresAt > now);
    return this.outstanding;
  }

  /** Wrong codes inside the window, dropping the ones that aged out. */
  private recentFailures(now: number): number {
    this.failures = this.failures.filter((at) => now - at < HUB_LINK_FAILURE_WINDOW_MS);
    return this.failures.length;
  }
}

/** The live hub's codes. */
export const hubLinkCodes = new LinkCodeBook();
