/**
 * Which address a provider key was checked at. In its own module, importing
 * nothing, so the key check and the credential write can both read it without
 * an import cycle.
 *
 * @module services/runtimes/connect/provider-address
 */

/** Anthropic's own API address: where Claude uses a saved key, unless the server's environment names another. */
export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com';

/**
 * Trim a base URL and drop any trailing slashes, so `https://host/v1/` and
 * `https://host/v1` probe the same address. Nothing else is rewritten: the
 * address a person entered is the address DorkOS talks to.
 *
 * @param baseURL - The raw base URL as entered.
 */
export function normalizeBaseURL(baseURL: string): string {
  return baseURL.trim().replace(/\/+$/, '');
}

/**
 * Whether a check at this address asked Anthropic itself. A blank address
 * means the service's own.
 *
 * @param baseURL - The address the key was checked at, if one was given.
 */
export function isAnthropicAddress(baseURL: string | null | undefined): boolean {
  const entered = normalizeBaseURL(baseURL ?? '');
  return entered === '' || entered === ANTHROPIC_BASE_URL;
}
