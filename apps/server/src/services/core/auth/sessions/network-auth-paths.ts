/**
 * Which Better Auth endpoints a network request may reach (DOR-4744).
 *
 * Over the network a device signs in with a one-time code from this computer
 * (`./network-sign-in-requests.ts`, `http/sign-in/network-sign-in.ts`), never a
 * password. So {@link networkAuthPathAllowed} names the only Better Auth
 * endpoints a network request reaches: reading the sign-in it already has, and
 * signing out. Every sign-in, sign-up, password, key and account endpoint is
 * refused there, and a password never crosses the network in the clear.
 *
 * @module services/core/auth/sessions/network-auth-paths
 */

/** The Better Auth endpoints a network request may reach. */
const NETWORK_AUTH_PATHS: ReadonlySet<string> = new Set([
  '/api/auth/get-session',
  '/api/auth/sign-out',
]);

/**
 * Whether a network request may reach this Better Auth endpoint.
 *
 * @param path - The normalized path Better Auth will route: lower case, no
 *   doubled or trailing slash.
 */
export function networkAuthPathAllowed(path: string): boolean {
  return NETWORK_AUTH_PATHS.has(path);
}
