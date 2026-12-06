/**
 * The desktop app's per-launch sharing-card key (ADR 261122-133041).
 *
 * The first-run sharing card's render counts as "shown" only from a person's
 * own app window. With login off and no owner, the server cannot tell the
 * window from any program on this computer, so the shell asks each server
 * process for a key over the process channel, never an environment variable
 * (agents, terminals and child processes inherit those) and never HTTP. The
 * server mints it once per process and keeps only its hash. The shell holds
 * it in memory and gives it only to the main frame of the app's own page,
 * which sends it with the card's report.
 * The server side is `apps/server/src/services/telemetry/desktop-card-key.ts`.
 *
 * @module main/sign-in/sharing-card-key
 */
import log from 'electron-log';

import type { ServerChild } from '../server-spawn';

/** How long the shell waits for the server to answer with a key. */
export const SHARING_CARD_KEY_TIMEOUT_MS = 2_000;

/** What the shell asks the server for. */
export const MINT_SHARING_CARD_KEY = 'mint-sharing-card-key';

/** What the server answers with. */
export const SHARING_CARD_KEY = 'sharing-card-key';

type KeyChild = Pick<ServerChild, 'on' | 'send'>;

/**
 * Each server process's key, asked once: the server mints only once, so a
 * second ask would get nothing. Held in memory only.
 */
const keys = new WeakMap<KeyChild, Promise<string | null>>();

/** Is this the server's answer, with a key or `null`? */
function isSharingCardKey(msg: unknown): msg is { type: string; key: string | null } {
  if (typeof msg !== 'object' || msg === null) return false;
  const { type, key } = msg as { type?: unknown; key?: unknown };
  return type === SHARING_CARD_KEY && (typeof key === 'string' || key === null);
}

/** Ask a server process for its key: the key, or `null` on no answer. */
function askForKey(child: KeyChild, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (key: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(key);
    };
    const timer = setTimeout(() => {
      log.warn('[sharing-card] The server did not answer with a key.');
      settle(null);
    }, timeoutMs);
    child.on('message', (msg) => {
      if (isSharingCardKey(msg)) settle(msg.key);
    });
    try {
      child.send({ type: MINT_SHARING_CARD_KEY });
    } catch (err) {
      log.warn('[sharing-card] Could not ask the server for a key.', err);
      settle(null);
    }
  });
}

/**
 * A server process's key, asked the first time and remembered for that
 * process. Never throws.
 *
 * @param child - The running server process.
 * @param timeoutMs - How long to wait for the answer.
 */
export function sharingCardKeyFor(
  child: KeyChild,
  timeoutMs = SHARING_CARD_KEY_TIMEOUT_MS
): Promise<string | null> {
  let key = keys.get(child);
  if (!key) {
    key = askForKey(child, timeoutMs);
    keys.set(child, key);
  }
  return key;
}
