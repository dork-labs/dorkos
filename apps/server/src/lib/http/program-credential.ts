/**
 * The headers only a program sends, and whether a request carries one. Pure:
 * it reads headers and nothing else, so the session gate and every person bar
 * ask the same question without importing each other.
 *
 * @module lib/http/program-credential
 */
import type { IncomingHttpHeaders } from 'node:http';

/**
 * Headers only a program sends: a bearer, an API key, or a proxy's credential.
 * The app sends none of them, so any one of them, valid or not, means a program
 * rather than the person. The session gate accepts exactly one of them, as one
 * `Authorization: Bearer` per-user key, and refuses the rest
 * (`services/core/auth/presented-key.ts`).
 */
export const PROGRAM_CREDENTIAL_HEADERS = [
  'authorization',
  'x-api-key',
  'proxy-authorization',
] as const;

/**
 * Whether a request carries any {@link PROGRAM_CREDENTIAL_HEADERS}: a program,
 * never the app, valid or not. The one definition every person bar reads.
 *
 * @param facts - The request's headers.
 */
export function presentsProgramCredential(facts: {
  readonly headers: IncomingHttpHeaders;
}): boolean {
  return PROGRAM_CREDENTIAL_HEADERS.some((name) => facts.headers[name] !== undefined);
}
