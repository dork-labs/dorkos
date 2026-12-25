/**
 * A read-aloud fingerprint of a full server-owned binding hash. Never a
 * credential: a person compares it by eye between two screens, and nothing
 * accepts it as proof of anything.
 *
 * WHY KERNEL. It moved out of `core/auth/step-up/` (spec
 * `computer-side-starts-alone` C23a, Security condition C12) because the
 * computer side's approval cards print it, and `core/auth` may not be on the
 * computer entry's import graph. It is pure: one hash in, one string out, no
 * I/O and no space state. Step-up verification stays in
 * `routes/step-up-guard.ts`; `toolApprovalHash` strips this code before it
 * hashes, so a card's code never feeds the hash it fingerprints.
 *
 * @module services/core/request-code/request-code
 */
import { createHash } from 'node:crypto';

const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Derive twelve base-30 digits from all of the bound hash, grouped for comparison. */
export function requestCodeForHash(fullHash: string): string {
  const digest = createHash('sha256').update('dorkos.request-code.v1\0').update(fullHash).digest();
  let value = digest.readBigUInt64BE(0);
  let code = '';
  for (let digit = 0; digit < 12; digit++) {
    code = ALPHABET[Number(value % 30n)] + code;
    value /= 30n;
  }
  return `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`;
}
