/**
 * The desktop app's per-launch sharing-card key (ADR 261122-133041,
 * "Upgrades": only a person's own app window counts as the card being shown).
 *
 * With login off and no owner, the server cannot tell the desktop app's window
 * from any program on this computer, so the app's window proves itself with a
 * key only the desktop shell holds:
 *
 * 1. **Mint.** The server leaves a one-time mint under a global symbol
 *    (the desktop bundles the server separately). When the server reports
 *    ready, the desktop entry (`apps/desktop/src/server-card-key.ts`) deletes
 *    that global, mints the key and sends it to the shell with its ready
 *    message, over the process channel. Never an environment variable:
 *    agents, terminals and the server's own restart inherit those. Never HTTP
 *    or a DorkOS tool. The mint works once and this module keeps only the
 *    key's hash.
 * 2. **Hand over.** The shell gives it only to the main frame of a page at the
 *    server's own origin, through its preload (`getSharingCardKey`).
 * 3. **Check.** The card's report sends it in `X-DorkOS-Card-Key`, and the
 *    route compares hashes in constant time.
 *
 * @module services/telemetry/desktop-card-key
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import { env } from '../../env.js';

/** The hash of this process's key, once minted. */
let keyHash: Buffer | null = null;

/** Whether the one mint has happened; a second ask gets nothing. */
let minted = false;

/** SHA-256 of a key, so the key itself is never held here. */
function hashKey(key: string): Buffer {
  return createHash('sha256').update(key, 'utf8').digest();
}

/**
 * Mint this process's key, once: the key, or `null` when this server is not
 * the desktop app's or the key was already handed out.
 *
 * @param managedBy - Who runs this server; `DORKOS_MANAGED_BY` by default.
 * @internal Exported for testing.
 */
export function mintDesktopCardKey(managedBy = env.DORKOS_MANAGED_BY): string | null {
  if (managedBy !== 'desktop' || minted) return null;
  minted = true;
  const key = randomBytes(32).toString('base64url');
  keyHash = hashKey(key);
  return key;
}

/**
 * Whether a request's key is this process's, in constant time. `false` before
 * a mint, and for anything that is not one non-empty string.
 *
 * @param presented - The header as sent, if any.
 */
export function desktopCardKeyMatches(presented: string | string[] | undefined): boolean {
  if (keyHash === null || typeof presented !== 'string' || presented.length === 0) return false;
  return timingSafeEqual(hashKey(presented), keyHash);
}

/**
 * Where the desktop entry finds the mint, inside the same process. A global
 * rather than an import because the desktop bundles the server separately, as
 * for the sign-in code (`DESKTOP_SIGN_IN_MINT`). The entry deletes it at ready.
 */
const DESKTOP_CARD_KEY_MINT = Symbol.for('dorkos.desktop.mintSharingCardKey');

/** Give the desktop entry its mint, when the desktop app runs this server. */
export function exposeDesktopCardKeyMint(): void {
  if (env.DORKOS_MANAGED_BY !== 'desktop') return;
  (globalThis as Record<symbol, unknown>)[DESKTOP_CARD_KEY_MINT] = () => mintDesktopCardKey();
}

/**
 * Forget the key. Tests only.
 *
 * @internal
 */
export function resetDesktopCardKeyForTests(): void {
  keyHash = null;
  minted = false;
}
