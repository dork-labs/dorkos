/**
 * Who each chat's last turn launched as, by the check the launch itself makes: the home its folder
 * resolves to for the agent it is dispatched as, or nobody (`agent-identity/agent-home.ts`). Kept as
 * the turn's rules object is held, so what the turn reads goes by the trusted sources and "Outside
 * text" setting of that agent. A turn the agent started itself runs in its chat's last launch.
 *
 * A Codex command can finish in a later turn than the one that started it, so its chats keep every
 * home a turn's reads were judged by. In memory only.
 *
 * @module services/core/turn-power/turn-rules/launch-home
 */
import { firstIdOf } from '../chat-outside-words.js';

/** How many chats are remembered, oldest dropped first: the bound of the marks themselves (`turn-levels.ts`). */
const MEMORY = 10_000;

/** One chat's last launch. */
export interface LaunchHome {
  /** The home it launched as; none for nobody. */
  readonly home?: string;
  /** Every agent the chat's reads may be judged by, `undefined` for nobody: one, or they differ. */
  readonly readers: readonly (string | undefined)[];
  /**
   * Set when neither the launch's folder nor its send names an agent, in a chat that keeps its
   * readers: a turn it starts itself goes by the agent the chat's own record holds, read then.
   */
  readonly byRecord?: true;
}

/** Each chat's last launch, by the chat's first id. */
const launches = new Map<string, LaunchHome>();

/**
 * Remember who a turn launches as.
 *
 * @param chatId - The chat, by any id it goes by.
 * @param home - The agent's home, or `undefined` when the launch runs as nobody.
 * @param also - For a runtime whose turns can read what an earlier one left running: the home the
 *   send alone names, and whether it named an agent. The chat then keeps its earlier readers too.
 */
export function noteLaunchHome(
  chatId: string,
  home: string | undefined,
  also?: { readonly sent: string | undefined; readonly named: boolean }
): void {
  const chat = firstIdOf(chatId);
  const readers = also
    ? [...new Set([...(launches.get(chat)?.readers ?? []), home, also.sent])]
    : [home];
  launches.delete(chat);
  const byRecord = also !== undefined && !also.named && home === undefined;
  launches.set(chat, {
    ...(home === undefined ? {} : { home }),
    readers,
    ...(byRecord ? { byRecord } : {}),
  });
  if (launches.size > MEMORY) launches.delete(launches.keys().next().value!);
}

/**
 * Who a chat's last turn launched as, or `undefined` when it has launched none in this process.
 *
 * @param chatId - The chat, by any id it goes by.
 */
export function launchHomeOf(chatId: string): LaunchHome | undefined {
  return launches.get(firstIdOf(chatId));
}
