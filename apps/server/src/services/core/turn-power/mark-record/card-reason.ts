/**
 * Why a card a turn's outside text caused asks (spec `fewer-asks` §8.4), worked out as the card is
 * raised, from what this process recorded about the turn that raised it. Words for a person only:
 * no gate reads it, and it never changes whether a card is raised.
 *
 * ## It says only what is known
 *
 * A read is named only when every source of the hold is known and the reads explain all of it, by
 * the checks `marks-from.ts` makes: the turn has a level of its own; it started clean, or marked
 * only by a carried hold whose sources were recorded; no outside-words note stands beside them;
 * and, since most cards also count a read the "Outside text" switch let through, none did.
 * Everything else is `unknown`: an unnamed source, a set past its cap, no source at all, a
 * continuation, a restart, a record that can't be read, or a failure here.
 *
 * So is a start marked for who sent it. The mark there means DorkOS couldn't prove the sender: every
 * group message counts, the owner's own among them, and so does a linked chat with no approver
 * list. No record a turn starts with proves the sender is outside the team, so nothing here gives
 * `outside-start`; whatever does must have that proof.
 *
 * ## Names
 *
 * An app is named by the connection store, by the connection the server verified. A host or a repo
 * is named only when the read is known to have reached it and nothing else, and, like an MCP
 * server, only when it fits the trusted-source shapes; anything else a call could have put there
 * gives the kind alone. A path is never kept.
 *
 * The gates that raise such a card, and record it, reach all of it here.
 *
 * @module services/core/turn-power/mark-record/card-reason
 */
import {
  APPROVAL_MARK_READS_MAX,
  ApprovalMarkReadSchema,
  TEAM_WRITE_WHY,
  type ApprovalMarkRead,
  type ApprovalMarkReason,
  type RaisedMarkReason,
  type TeamWriteWhy,
} from '@dorkos/shared/approval-schemas';
import { TRUSTED_CODE_HOSTS } from '@dorkos/shared/permissions';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import { logger } from '../../../../lib/logger.js';
import { firstIdOf, turnLetOutsideTextThrough } from '../chat-outside-words.js';
import { holdToKeep } from './card-offers.js';
import { everOutsideOf } from './ever-outside.js';
import { trustedEntryNow } from './source-blocks.js';
import { otherChatLetReadThrough } from './switch-reads.js';
import { roomTurnReadOutsideWords } from '../outside-words.js';
import { turnReadOutsideWords, wholeChatIsClean } from '../outsider-turn.js';
import { lastTurnLevelOf } from '../turn-levels.js';
import {
  chatEverSources,
  chatReadSources,
  chatStartSources,
  startTakesOutsideTextSwitch,
  turnStart,
} from '../turn-start-marks.js';

export {
  keptGateHolds,
  recordMarkCard,
  recordMarkRefused,
  turnReadOutsideWords,
} from '../outsider-turn.js';

/** DorkOS can't tell what the agent read. */
const UNKNOWN: ApprovalMarkReason = Object.freeze({ kind: 'unknown' });

/** The most sources a set may hold and still be named: past it, the reads were not all kept. */
const SOURCES_MAX = 256;

/** The turn a card came from, as the gate that raised it verified it. */
export interface MarkReasonTurn {
  /** Every id the gate knows the calling chat by; more than one chat reads as unknown. */
  sessionIds: readonly (string | null | undefined)[];
  /** The agent's home, from its verified identity, when known. */
  agentPath?: string | undefined;
}

/** What the gate that raised a card decided about it (`markGateOf` in `marked-turn-holds.ts`). */
export interface MarkGate {
  /** Which rule for team work asked, when one did; checked against the list. */
  teamWriteWhy?: unknown;
  /**
   * Set when the mark is the only reason the card was raised, with the kind of gate that asked:
   * `kept`, one the Outside text switch never lifts, or `switch`, one that follows it. Absent, the
   * card offers nothing.
   */
  markAlone?: 'kept' | 'switch';
}

/** An app's name by the connection that was read, or `undefined` when the store has none. */
type AppNameOf = (connectionId: string) => string | undefined;

let appNameOf: AppNameOf | undefined;

/**
 * Set how a connected app is named: from the connection store. Called once at startup; until
 * then, and in tests that set none, an app is given by its kind.
 *
 * @param next - The lookup, or `undefined`.
 */
export function setMarkReasonAppNames(next: AppNameOf | undefined): void {
  appNameOf = next;
}

/** The first of these reads that fits the shape a card may hold, most said first. */
function fitting(...candidates: ApprovalMarkRead[]): ApprovalMarkRead {
  const found = candidates.find((read) => ApprovalMarkReadSchema.safeParse(read).success);
  return found ?? candidates[candidates.length - 1]!;
}

/** The one host a command or a page reached: a code host, with its repo, or a website. */
function hostRead(
  source: Extract<ReadMarkSource, { kind: 'shell-network' | 'web' }>
): ApprovalMarkRead {
  const { host } = source;
  // A command that may have reached another host too is not named for this one.
  if (host === undefined || source.soleHost !== true) return { kind: 'website' };
  if (!TRUSTED_CODE_HOSTS.includes(host)) {
    return fitting({ kind: 'website', host }, { kind: 'website' });
  }
  const repo =
    source.kind === 'shell-network' && source.soleRepo === true ? source.repo : undefined;
  return fitting(
    { kind: 'code-host', host, ...(repo !== undefined ? { repo } : {}) },
    { kind: 'code-host', host },
    { kind: 'code-host' }
  );
}

/** One source as a card may say it, or `undefined` for one nobody can place. */
function readOf(source: ReadMarkSource): ApprovalMarkRead | undefined {
  switch (source.kind) {
    case 'connector': {
      const app = appNameOf?.(source.connectionId);
      return fitting({ kind: 'app', ...(app !== undefined ? { app } : {}) }, { kind: 'app' });
    }
    case 'shell-network':
    case 'web':
      return hostRead(source);
    case 'mcp':
      return fitting({ kind: 'mcp-server', server: source.server }, { kind: 'mcp-server' });
    case 'file-place':
      return { kind: 'folder' };
    case 'room':
    case 'chat':
    case 'memory':
    case 'dorkos-tool':
      return { kind: source.kind };
    default:
      return undefined;
  }
}

/** The reads a card names, or `unknown` when any of them can't be placed or there are none. */
function readsReason(sources: readonly ReadMarkSource[] | undefined): ApprovalMarkReason {
  if (!sources || sources.length === 0 || sources.length > SOURCES_MAX) return UNKNOWN;
  const distinct = new Map<string, ApprovalMarkRead>();
  for (const source of sources) {
    const read = readOf(source);
    if (!read) return UNKNOWN;
    distinct.set(JSON.stringify(read), read);
  }
  const reads = [...distinct.values()];
  return {
    kind: 'reads',
    reads: reads.slice(0, APPROVAL_MARK_READS_MAX),
    more: Math.max(0, reads.length - APPROVAL_MARK_READS_MAX),
  };
}

/**
 * Every source behind a turn that holds outside words itself, and whether it started clean, or
 * `undefined` when its reads don't explain the whole hold.
 */
function ownHold(
  chat: string,
  agentPath: string | undefined
): { sources: readonly ReadMarkSource[]; startedClean: boolean } | undefined {
  const start = turnStart(chat);
  if (turnLetOutsideTextThrough(chat, agentPath)) return undefined;
  if (start === 'marked' && chatStartSources(chat)) {
    const sources = chatEverSources(chat);
    return sources && { sources, startedClean: false };
  }
  if (start !== 'clean' || roomTurnReadOutsideWords(chat)) return undefined;
  return { sources: chatReadSources(chat), startedClean: true };
}

/** Why a turn that holds outside words itself asks, and what its card may offer. */
function ownHoldReason(
  chat: string,
  agentPath: string | undefined,
  gate: MarkGate
): RaisedMarkReason {
  const own = ownHold(chat, agentPath);
  if (!own) return UNKNOWN;
  const { sources, startedClean } = own;
  // A source the owner trusts now is not why a carried hold stands.
  const reason = readsReason(
    startedClean
      ? sources
      : sources.filter((source) => trustedEntryNow(source, agentPath) === undefined)
  );
  if (reason.kind !== 'reads' || gate.markAlone === undefined) return reason;
  const agentSetting =
    startedClean && gate.markAlone === 'switch' && startTakesOutsideTextSwitch(chat);
  const hold = holdToKeep(sources, agentPath, agentSetting);
  return hold ? { ...reason, hold } : reason;
}

/** Why a change to team work asks: one of the fixed words, or `other` for anything else. */
function teamWriteReason(why: unknown): ApprovalMarkReason {
  return (TEAM_WRITE_WHY as readonly unknown[]).includes(why)
    ? { kind: 'team-write', why: why as TeamWriteWhy }
    : { kind: 'other' };
}

/**
 * Why a card this turn's outside text caused asks. Never throws: a card is raised whatever this
 * finds, and what can't be worked out is `unknown`. Only a turn whose own reads explain its hold
 * brings anything to offer (`card-offers.ts`); a change to team work never does.
 *
 * @param turn - The turn that raised the card.
 * @param gate - What the gate that raised it decided.
 */
export function markReasonOf(turn: MarkReasonTurn, gate: MarkGate = {}): RaisedMarkReason {
  try {
    if (gate.teamWriteWhy !== undefined) return teamWriteReason(gate.teamWriteWhy);
    const named = turn.sessionIds.filter((id): id is string => typeof id === 'string' && id !== '');
    if (new Set(named.map(firstIdOf)).size !== 1) return UNKNOWN;
    // The turn's own level, never one read off the agent's other running turns.
    const placed = named.filter((id) => lastTurnLevelOf(id) !== undefined);
    const chat = placed.find((id) => turnReadOutsideWords(id, turn.agentPath));
    if (chat !== undefined) return ownHoldReason(chat, turn.agentPath, gate);
    const quiet = placed[0];
    if (quiet === undefined) return UNKNOWN;
    if (turn.agentPath !== undefined && otherChatLetReadThrough(firstIdOf(quiet), turn.agentPath)) {
      return { kind: 'other-chat' };
    }
    // This turn is clean, but the chat still holds what an earlier one read.
    if (wholeChatIsClean(quiet, turn.agentPath)) return UNKNOWN;
    const untrusted = (sources: readonly ReadMarkSource[] | undefined) =>
      sources?.filter((s) => trustedEntryNow(s, turn.agentPath) === undefined);
    // The saved record names what a turn before a restart read, which memory holds as unknown.
    const saved = everOutsideOf(quiet);
    const recorded = saved === 'unreadable' ? undefined : untrusted(saved);
    return readsReason(recorded?.length ? recorded : untrusted(chatEverSources(quiet)));
  } catch (err) {
    logger.warn('[approvals] could not tell why a card asks; it says so', { err: String(err) });
    return UNKNOWN;
  }
}
