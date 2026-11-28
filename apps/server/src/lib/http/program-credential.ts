/**
 * What credential a request presents, decided once, by one function
 * ({@link presentedCredential}), for the session gate and every person bar
 * alike (DOR-5313, Security t1j). Pure: it reads headers and nothing else.
 *
 * The rule, whole:
 *
 * - **`Authorization` with the Bearer scheme**, in any case, presents a key:
 *   `Bearer <key>` (or `bearer <key>`), one token and nothing else. The gate
 *   verifies it.
 * - **`Authorization` with the Basic scheme** is not a DorkOS credential. A
 *   tunnel's basic auth makes the browser send it on every request, so it is
 *   ignored everywhere, in every posture: the request reads as if it carried
 *   no `Authorization` at all, and the person keeps the person bar.
 * - **`X-Api-Key`** presents a key, and is refused: a key rides only as a
 *   bearer.
 * - **Anything else** is refused rather than ignored: another scheme
 *   (`Token x`), a malformed value, a `Proxy-Authorization` (a proxy's
 *   credential, which the app never sends), or more than one `Authorization`
 *   header (Node keeps the first and drops the rest, so they are counted in
 *   the raw headers).
 *
 * @module lib/http/program-credential
 */
import type { IncomingHttpHeaders } from 'node:http';

/** What a request's credential headers present. */
export type PresentedCredential =
  /** No DorkOS credential (none at all, or only Basic). */
  | { readonly kind: 'none' }
  /** One bearer key, for the gate to verify. */
  | { readonly kind: 'key'; readonly token: string }
  /** A credential DorkOS refuses: see the module doc. */
  | { readonly kind: 'refused'; readonly reason: 'not-one-bearer' | 'two-authorizations' };

/** What {@link presentedCredential} reads. */
export interface CredentialHeaders {
  /** The headers as Node parsed them (lower-case names). */
  readonly headers: IncomingHttpHeaders;
  /** Node's raw header list, when the surface has it, to count repeated `Authorization`. */
  readonly rawHeaders?: readonly string[];
}

/** A bearer value: one token of non-space, non-comma characters, and nothing else. */
const BEARER = /^bearer +([^\s,]+)$/i;
/** The Basic scheme, any case. Its value is not read. */
const BASIC = /^basic(?: |$)/i;

/**
 * How many `Authorization` headers the request carried, by Node's raw list.
 *
 * @param rawHeaders - Node's `rawHeaders`: name, value, name, value.
 */
function authorizationCount(rawHeaders: readonly string[]): number {
  let count = 0;
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (rawHeaders[i]!.toLowerCase() === 'authorization') count += 1;
  }
  return count;
}

/**
 * What credential a request presents, by the rule in the module doc.
 *
 * @param request - Its headers and, where the surface has them, its raw headers.
 */
export function presentedCredential(request: CredentialHeaders): PresentedCredential {
  const { headers } = request;
  if (request.rawHeaders && authorizationCount(request.rawHeaders) > 1) {
    return { kind: 'refused', reason: 'two-authorizations' };
  }
  if (headers['x-api-key'] !== undefined || headers['proxy-authorization'] !== undefined) {
    return { kind: 'refused', reason: 'not-one-bearer' };
  }
  const authorization = headers.authorization;
  if (authorization === undefined) return { kind: 'none' };
  if (BASIC.test(authorization)) return { kind: 'none' };
  const bearer = BEARER.exec(authorization);
  return bearer
    ? { kind: 'key', token: bearer[1]! }
    : { kind: 'refused', reason: 'not-one-bearer' };
}

/**
 * Whether a request presents a program credential: a key, or anything DorkOS
 * refuses. Never the app, and never a tunnel's Basic auth. The one answer every
 * person bar reads.
 *
 * @param facts - The request's headers.
 */
export function presentsProgramCredential(facts: CredentialHeaders): boolean {
  return presentedCredential(facts).kind !== 'none';
}
