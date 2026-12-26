/**
 * A read in a chat whose turns were judged by more than one agent (`turn-rules/launch-home.ts`): a
 * Codex command can finish in a later turn than the one that started it. It takes the strict side of
 * each: the chat is marked, and an agent whose "Outside text" switch lets reads through counts it as
 * one (`switch-reads.ts`), for the checks the switch never lifts.
 *
 * @module services/core/turn-power/mark-record/several-readers
 */
import { firstIdOf } from '../chat-outside-words.js';
import type { ReadMarkSource } from './mark-source.js';
import { outsideTextStopFor } from './outside-text-switch.js';
import { noteSwitchRead } from './switch-reads.js';

/** Marks a chat's running turn (`markRunningTurnOutsider`). */
type Mark = (
  sessionId: string,
  agentPath: string | undefined,
  source: ReadMarkSource | undefined,
  options: { mayTrust: false }
) => void;

/**
 * Mark a chat for a read any of several agents may be the reader of.
 *
 * @param mark - Marks the running turn.
 * @param sessionId - The chat.
 * @param homes - The agents' homes, `undefined` for nobody.
 * @param source - What was read.
 */
export function markReadBySeveral(
  mark: Mark,
  sessionId: string,
  homes: readonly (string | undefined)[],
  source: ReadMarkSource | undefined
): void {
  for (const home of homes) mark(sessionId, home, source, { mayTrust: false });
  const letting = homes.filter((home) => outsideTextStopFor(home) !== 'ask');
  if (letting.length === 0) return;
  const carries = letting.some((home) => outsideTextStopFor(home) === 'record-only');
  // One entry names one agent; one that names none counts for every agent.
  const agent = letting.length === 1 ? letting[0] : undefined;
  noteSwitchRead(firstIdOf(sessionId), agent, carries ? 'record-only' : 'off');
}
