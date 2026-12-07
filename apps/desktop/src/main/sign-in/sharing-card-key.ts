/**
 * The desktop app's per-launch sharing-card key (ADR 261122-133041).
 *
 * The first-run sharing card's render counts as "shown" only from a person's
 * own app window. With login off and no owner, the server cannot tell the
 * window from any program on this computer, so each server process hands the
 * shell a key with its ready message, over the process channel: never an
 * environment variable (agents, terminals and child processes inherit those)
 * and never HTTP. The server process mints it once and keeps only its hash
 * (`apps/server/src/services/telemetry/desktop-card-key.ts`,
 * `apps/desktop/src/server-card-key.ts`). The shell holds it in memory and
 * gives it only to the main frame of the app's own page, which sends it with
 * the card's report.
 *
 * @module main/sign-in/sharing-card-key
 */
import type { ServerChild } from '../server-spawn';

type KeyChild = Pick<ServerChild, 'on'>;

/** Each server process's key, from its ready message. Held in memory only. */
const keys = new WeakMap<KeyChild, string>();

/**
 * Keep the key a server process's ready message carried, if any.
 *
 * @param child - The server process that said it is ready.
 * @param ready - Its ready message.
 */
export function rememberSharingCardKey(child: KeyChild, ready: unknown): void {
  const key = (ready as { sharingCardKey?: unknown } | null)?.sharingCardKey;
  if (typeof key === 'string' && key.length > 0) keys.set(child, key);
}

/**
 * A server process's key, or `null` when its ready message carried none.
 *
 * @param child - The running server process.
 */
export function sharingCardKeyFor(child: KeyChild): string | null {
  return keys.get(child) ?? null;
}
