/**
 * The approve page's address and request code, shared by the hub's page, the
 * approve page and the computer so the three never drift apart.
 *
 * **Opening the approve page.** The hub's page opens the statement's own
 * `origin` plus {@link STEP_UP_APPROVE_PATH}, so the address comes from the
 * signed statement and never from hub config. It adds its own origin in the
 * fragment under {@link STEP_UP_HUB_FRAGMENT_KEY}. The approve page has no
 * statement on load, so that hint is the only place it may send `ready` to,
 * never `'*'`. It is a hint for `ready` and nothing else: the approve page
 * still takes `dorkos.stepup.request` only from `window.opener`, and only when
 * `event.origin` and the signed statement's `hubOrigin` both equal it. A
 * forged hint earns an empty `ready`, since any request it sends then fails
 * the `hubOrigin` check. A missing or invalid hint means no `ready`.
 *
 * **The request code.** Twelve read-aloud characters in three groups of four,
 * worked out from `SHA-256` of the exact statement bytes. Each side computes
 * it from the bytes it holds and never shows a code it was handed (design B4
 * §2, Security Q3). A new statement is a new code, so approve and deny, or a
 * second try, each show their own. Display only, never typed.
 *
 * Isomorphic, like `step-up.ts`: WebCrypto, `TextEncoder` and `URL` only.
 *
 * @module step-up-page
 */
import { HttpsOriginSchema } from './hub-assignment.js';

/** The path of the approve page on the statement's `origin`. */
export const STEP_UP_APPROVE_PATH = '/approve';

/** The fragment key that carries the hub's own origin to the approve page. */
export const STEP_UP_HUB_FRAGMENT_KEY = 'hub';

/** The longest hub origin a hint may carry: the statement's own `hubOrigin` cap. */
const MAX_HUB_ORIGIN_LENGTH = 256;

/** Tags the hash, so a request code can never equal a fingerprint made for anything else. */
const REQUEST_CODE_DOMAIN = 'dorkos.request-code.v1\0';

/** Thirty characters with no 0/O, 1/I/L or U/V lookalikes. */
const REQUEST_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

/** How many characters a request code has, before its dashes. */
const REQUEST_CODE_LENGTH = 12;

/** Bytes of the tagged digest a request code is read from. */
const REQUEST_CODE_SOURCE_BYTES = 8;

/**
 * The approve page's address for a statement, carrying the hub's origin as
 * the `ready` hint.
 *
 * @param statement - The decoded statement; only its signed `origin` is read.
 * @param hubOrigin - The hub page's own origin (`location.origin`).
 * @returns `origin + /approve#hub=<hubOrigin, URI-encoded>`.
 */
export function stepUpApproveUrl(statement: { origin: string }, hubOrigin: string): string {
  const url = new URL(STEP_UP_APPROVE_PATH, statement.origin);
  url.hash = `${STEP_UP_HUB_FRAGMENT_KEY}=${encodeURIComponent(hubOrigin)}`;
  return url.href;
}

/**
 * The hub origin an approve page may send `ready` to, read from its own
 * fragment. Only an https origin and nothing more passes; anything else is
 * `null`, and the page then sends no `ready` at all.
 *
 * @param hash - The approve page's `location.hash`, with or without its `#`.
 * @returns The hub origin, or `null` when the hint is missing or invalid.
 */
export function readStepUpHubHint(hash: string): string | null {
  const params = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const values = params.getAll(STEP_UP_HUB_FRAGMENT_KEY);
  // Exactly one: two hints would let two readers pick different ones.
  if (values.length !== 1) return null;
  const parsed = HttpsOriginSchema.max(MAX_HUB_ORIGIN_LENGTH).safeParse(values[0]);
  return parsed.success ? parsed.data : null;
}

/** Lowercase hex of some bytes. */
function hex(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += byte.toString(16).padStart(2, '0');
  return text;
}

/**
 * The request code for a full hash, as lowercase hex: twelve base-30
 * characters from the first eight bytes of the tagged digest, big-endian, in
 * groups of four. The computer derives every request code this way
 * (`requestCodeForHash` on the server, pinned to the same test vectors).
 *
 * @param fullHash - A full hash as hex text, used as given.
 * @returns The code: three dash-separated groups of four characters.
 */
export async function requestCodeForHashHex(fullHash: string): Promise<string> {
  const input = new TextEncoder().encode(REQUEST_CODE_DOMAIN + fullHash);
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', input));
  let value = 0n;
  for (const byte of digest.subarray(0, REQUEST_CODE_SOURCE_BYTES)) {
    value = (value << 8n) | BigInt(byte);
  }
  let code = '';
  for (let digit = 0; digit < REQUEST_CODE_LENGTH; digit++) {
    code = REQUEST_CODE_ALPHABET[Number(value % 30n)]! + code;
    value /= 30n;
  }
  return `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`;
}

/**
 * The request code of a statement: {@link requestCodeForHashHex} of the
 * lowercase hex `SHA-256` of its exact bytes. The approve page calls it with
 * the bytes it renders, the hub's page with the bytes it sends, and the
 * computer with the bytes it issued.
 *
 * @param bytes - The statement bytes, exactly as sent.
 * @returns The statement's request code.
 */
export async function stepUpRequestCode(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes.slice());
  return requestCodeForHashHex(hex(new Uint8Array(digest)));
}
