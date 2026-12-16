/**
 * Take the server's sharing-card key mint off the global it was left on (ADR
 * 261122-133041), inside the server process.
 *
 * The server sets the mint under a global symbol because the desktop bundles
 * the server separately (`apps/server/src/services/telemetry/desktop-card-key.ts`).
 * Any code in this process could call a global, a mini app's server half
 * among it, so the entry takes it the moment the server reports ready: it
 * deletes the global, mints the key at once, and hands it to the shell with
 * its ready message. After that nothing in this process can mint one.
 *
 * @module server-card-key
 */

/**
 * The global the server leaves the mint under.
 *
 * @internal Exported for testing.
 */
export const SHARING_CARD_KEY_MINT = Symbol.for('dorkos.desktop.mintSharingCardKey');

/**
 * Delete the mint's global and mint the key: the key, or `null` when there is
 * no mint (not the desktop app's server) or it was already used.
 *
 * @param scope - Where the mint lives; `globalThis` by default.
 */
export function takeSharingCardKey(
  scope: Record<symbol, unknown> = globalThis as Record<symbol, unknown>
): string | null {
  const mint = scope[SHARING_CARD_KEY_MINT];
  delete scope[SHARING_CARD_KEY_MINT];
  if (typeof mint !== 'function') return null;
  const key: unknown = mint();
  return typeof key === 'string' ? key : null;
}
