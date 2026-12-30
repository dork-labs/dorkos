/**
 * The limit of the API key whose work a chat's latest turn did, and what that turn hands to work
 * it starts. A key at Full autonomy, a person and an agent leave no limit, so nothing here changes
 * what their turns start.
 *
 * @module services/core/turn-power/chat-row/chat-key-limit
 */
import type {
  TurnPermissionBound,
  TurnPermissionCeiling,
  TurnPermissionLevel,
} from '@dorkos/shared/agent-runtime';
import { joinCeilings, keyLimitOf } from '@dorkos/shared/merged-holds';
import { ceilingBounds } from '@dorkos/shared/permission-semantics';
import { chatKeys, storedKeyLimitOf, turnHoldOf } from '../continuation-hold.js';
import { latestTurnLevelAmong, marksOf } from '../turn-levels.js';
import { ceilingCarrying } from '../turn-marks.js';
import { keyLimitElsewhere } from './chat-turn-record.js';

/**
 * The limit of the key that started the chat's latest turn: from what that turn started with, kept
 * on the chat's row, never from the key's settings now. When this process ran the turn but the
 * row's limit is not known, the level the turn ran at stands in. A turn on another computer since
 * then is the latest one ({@link keyLimitElsewhere}); when this process cannot tell whether there
 * was one, the row says. `undefined` when no key below Full autonomy did.
 *
 * @param sessionId - The chat, by any id it answers to.
 */
export function chatKeyLimit(sessionId: string): TurnPermissionCeiling | undefined {
  const elsewhere = keyLimitElsewhere(sessionId);
  const unknown = elsewhere === 'unknown';
  if (elsewhere !== undefined && !unknown) return elsewhere ?? undefined;
  const latest = latestTurnLevelAmong(chatKeys(sessionId));
  if (!unknown && latest !== undefined && latest.byKey !== true) return undefined;
  const kept = unknown ? storedKeyLimitOf(sessionId) : keyLimitOf(turnHoldOf(sessionId).limit);
  if (kept !== undefined || latest?.byKey !== true) return kept;
  return { asks: latest.asks, reach: latest.reach, byKey: true };
}

/** A bound's level and key record, without its marks: those travel on their own. */
function withoutMarks(bound: TurnPermissionBound): TurnPermissionBound {
  if (bound === 'runtime-default') return bound;
  const { outsider: _outsider, teammate: _teammate, ...level } = bound;
  return level;
}

/**
 * The key's limit a chat's latest turn hands to work it causes in another chat ({@link chatKeyLimit}
 * without the turn's marks). `undefined` when no key below Full autonomy started that turn.
 *
 * @param sessionId - The chat the work comes from.
 */
export function handedKeyLimit(sessionId: string): TurnPermissionCeiling | undefined {
  const limit = chatKeyLimit(sessionId);
  if (limit === undefined) return undefined;
  return ceilingBounds(limit)
    .map((bound): TurnPermissionCeiling => withoutMarks(bound))
    .reduce<TurnPermissionCeiling | undefined>(joinCeilings, undefined);
}

/** The chats an agent has a turn running in now, marked or not, by its home. */
type RunningChats = (agentPath: string) => readonly string[];

let runningChats: RunningChats | undefined;

/**
 * Hand over (or clear) how an agent's running chats are read, from the run record. Called at boot.
 *
 * @param next - The reader; `undefined` clears it.
 */
export function setRunningChats(next: RunningChats | undefined): void {
  runningChats = next;
}

/** Every key limit behind an agent's running turns: any of them may be where a call came from. */
function runningKeyLimit(agentPath: string): TurnPermissionCeiling | undefined {
  return (runningChats?.(agentPath) ?? [])
    .map(handedKeyLimit)
    .reduce<TurnPermissionCeiling | undefined>(joinCeilings, undefined);
}

/**
 * What work a caller starts must carry from the caller's turn, or `undefined` for nothing. Read by
 * `session_start`, `agent.send` and an agent's message over HTTP, which start the new turn under it:
 *
 * - a teammate's chain, when one started the caller's turn. It lowers nothing (`ceilingCarrying`);
 * - the limit of the API key that started the caller's turn, so the new turn runs no higher: read
 *   from the calling session, else the chat the agent's token names, whether or not its turn still
 *   runs, else every running turn of the agent.
 *
 * @param sessionId - The calling session, when the surface verified one.
 * @param agentPath - The calling agent's home, from its verified identity.
 * @param tokenChat - The chat the agent's verified token names, when it names one.
 */
export function markedBoundOf(
  sessionId: string | null | undefined,
  agentPath: string | undefined,
  tokenChat?: string
): TurnPermissionCeiling | undefined {
  const carried: TurnPermissionLevel | undefined = ceilingCarrying(
    marksOf(sessionId, agentPath)
  ) as TurnPermissionLevel | undefined;
  const chat = sessionId || tokenChat;
  if (chat) return joinCeilings(carried, handedKeyLimit(chat));
  return joinCeilings(carried, agentPath !== undefined ? runningKeyLimit(agentPath) : undefined);
}
