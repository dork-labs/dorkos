/**
 * How a conversation's latest turn STARTED (DOR-4693): with the outsider mark (a stranger's hold,
 * a network sign-in's, a mark carried on from earlier work, a continuation of a held turn) or clean.
 * A read during the turn adds the mark later (`markRunningTurnOutsider`) and never writes here, so
 * a check can tell a page the agent read from a turn somebody outside started. Written only as a
 * turn starts, under the id it was sent with and the conversation's first id; kept in memory and
 * bounded, oldest first, as the levels are.
 *
 * Fails closed: only a start recorded clean reads as clean. An id with no record, a restart or a
 * second id nobody linked, reads as started marked.
 *
 * @module services/core/turn-power/turn-start-marks
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { CarriedHoldRead } from '@dorkos/shared/computer-records';
import { primaryOf } from '../../session/resolution/session-key-registry.js';
import { noteWordsJoinedTurn, startSourcesOf } from './carried-sources.js';
import {
  addEverSources,
  carriedWithRecord,
  carryEverRead,
  everSourcesOf,
  readSourcesOf,
  type ReadMarkSource,
} from './live-outsider-turns.js';
import { UNKNOWN_READ_SOURCE } from './mark-record/mark-source.js';
import { carryEverOutside } from './mark-record/ever-outside.js';
import type { ChainOriginKeeper } from './chain-origin/origin-seam.js';

/**
 * What answers before boot wires the keeper, and on a computer with no space side: nothing is kept,
 * and every chat's chain reads as `unknown`, so whatever asks who started it asks a person.
 */
const NO_KEEPER: ChainOriginKeeper = {
  aliasChainOrigin: () => {},
  carryChainOrigin: () => {},
  chainOriginOf: () => 'unknown',
  followTurn: (_sessionId, _opts, events) => events,
  joinDelivered: () => {},
  liveChainOriginOf: () => 'unknown',
  noteChainOriginAtStart: () => {},
  noteChatMinted: () => {},
  noteFlaggedStart: () => {},
  noteMessageOrigin: () => {},
  noteRoomChainOrigin: () => {},
  noteSeatBornHere: () => {},
  noteTurnDelivery: () => {},
  originHandedOn: () => 'unknown',
  resetChainOrigins: () => {},
  startTakesOutsideTextSwitch: () => false,
};

let keeper = NO_KEEPER;

/**
 * Hand in what keeps who started the chain each chat's turn belongs to (`chain-origin/`). Set once
 * at boot (`wireChainOrigins`), before any turn; the level seam reaches it only through here.
 *
 * @param next - The keeper, or `undefined` for none.
 */
export function setChainOriginKeeper(next: ChainOriginKeeper | undefined): void {
  keeper = next ?? NO_KEEPER;
}

/** Carry a chat's origin to the id it goes by next: the stricter of the two. */
export const aliasChainOrigin: ChainOriginKeeper['aliasChainOrigin'] = (...args) =>
  keeper.aliasChainOrigin(...args);

/** Carry a chat's origin onto a different chat that replaces it: the stricter of the two. */
export const carryChainOrigin: ChainOriginKeeper['carryChainOrigin'] = (...args) =>
  keeper.carryChainOrigin(...args);

/** Who started the chain the chat's latest turn belongs to, from the saved record. */
export const chainOriginOf: ChainOriginKeeper['chainOriginOf'] = (...args) =>
  keeper.chainOriginOf(...args);

/** The narrower answer this process alone keeps (`chain-origin/live-origins.ts`). */
export const liveChainOriginOf: ChainOriginKeeper['liveChainOriginOf'] = (...args) =>
  keeper.liveChainOriginOf(...args);

/** Record a turn's chain origin as it starts. Called by the level seam once per real start. */
export const noteChainOriginAtStart: ChainOriginKeeper['noteChainOriginAtStart'] = (...args) =>
  keeper.noteChainOriginAtStart(...args);

/** Note that DorkOS just minted a chat, before anything ran in it. */
export const noteChatMinted: ChainOriginKeeper['noteChatMinted'] = (...args) =>
  keeper.noteChatMinted(...args);

/** Note that the next turn runs a schedule a marked turn once made or edited. */
export const noteFlaggedStart: ChainOriginKeeper['noteFlaggedStart'] = (...args) =>
  keeper.noteFlaggedStart(...args);

/** Note who started the chain of a message about to be handed to a chat. */
export const noteMessageOrigin: ChainOriginKeeper['noteMessageOrigin'] = (...args) =>
  keeper.noteMessageOrigin(...args);

/** Note what a room turn's runner worked out, just before it hands the turn over. */
export const noteRoomChainOrigin: ChainOriginKeeper['noteRoomChainOrigin'] = (...args) =>
  keeper.noteRoomChainOrigin(...args);

/**
 * Note that a room seat chat's first turn is launching in this process.
 *
 * @internal Exported for testing.
 */
export const noteSeatBornHere: ChainOriginKeeper['noteSeatBornHere'] = (...args) =>
  keeper.noteSeatBornHere(...args);

/** A chat's origin as what its agent writes hands it on. */
export const originHandedOn: ChainOriginKeeper['originHandedOn'] = (...args) =>
  keeper.originHandedOn(...args);

/**
 * Forget every origin this process remembers, as a restart does.
 *
 * @internal Exported for testing.
 */
export const resetChainOrigins: ChainOriginKeeper['resetChainOrigins'] = () =>
  keeper.resetChainOrigins();

/** Whether the "Outside text" switch may let a read through in this chat's turn. */
export const startTakesOutsideTextSwitch: ChainOriginKeeper['startTakesOutsideTextSwitch'] = (
  ...args
) => keeper.startTakesOutsideTextSwitch(...args);

/**
 * Wrap a runtime so words delivered into a running turn ({@link AgentRuntime.deliverIntoTurn}, the
 * one ingress for a steer and a stage) join that chat's origin first, and a start a carried hold
 * explained is explained no more (`carried-sources.ts`). It also follows each turn from its start
 * to its end (`chain-origin/turn-moment.ts`). The keeper is read at each call, so a runtime wrapped
 * before boot wires it is followed all the same.
 *
 * @param runtime - The runtime the level seam wraps.
 */
export function loosenOriginOnDelivery(runtime: AgentRuntime): AgentRuntime {
  return new Proxy(runtime, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (prop === 'sendMessage' && typeof value === 'function') {
        return (...args: Parameters<AgentRuntime['sendMessage']>) =>
          keeper.followTurn(
            args[0],
            args[2],
            (value as AgentRuntime['sendMessage']).apply(target, args)
          );
      }
      if (prop === 'executeCommandIntent' && typeof value === 'function') {
        const run = value as AgentRuntime['executeCommandIntent'];
        return (...args: Parameters<typeof run>) =>
          keeper.followTurn(args[0], undefined, run.apply(target, args));
      }
      if (prop !== 'deliverIntoTurn' || typeof value !== 'function') {
        return typeof value === 'function' ? value.bind(target) : value;
      }
      const deliver = value as NonNullable<AgentRuntime['deliverIntoTurn']>;
      return (...args: Parameters<typeof deliver>) => {
        const [sessionId, , opts] = args;
        keeper.joinDelivered(sessionId, opts);
        // Nor does what its start carried explain it any more (Fewer asks §8.2).
        noteWordsJoinedTurn(primaryOf(sessionId));
        keeper.noteTurnDelivery(sessionId);
        return deliver.apply(target, args);
      };
    },
  });
}

/** How many conversations are remembered. */
const MEMORY = 10_000;

/** Each conversation's latest start: `true` started marked, `false` started clean. */
const starts = new Map<string, boolean>();

/**
 * Record how a turn started. Called by the level seam as each turn starts.
 *
 * @param sessionId - The id the turn was sent under.
 * @param outsider - Whether the turn started marked.
 */
export function noteTurnStart(sessionId: string, outsider: boolean): void {
  for (const id of new Set([sessionId, primaryOf(sessionId)])) {
    starts.delete(id);
    starts.set(id, outsider);
  }
  while (starts.size > MEMORY) starts.delete(starts.keys().next().value!);
}

/**
 * Carry how a turn started to the id its session goes by next. A marked start always carries;
 * a clean one only fills an id with no record of its own.
 *
 * @param from - The id the turn was noted under.
 * @param to - The id the session is known by now.
 */
export function aliasTurnStart(from: string, to: string): void {
  if (from === to || !starts.has(from)) return;
  if (starts.get(from) === true || !starts.has(to)) starts.set(to, starts.get(from)!);
}

/** How a conversation's latest turn started, as this process recorded it. */
export type TurnStart = 'marked' | 'clean' | 'unknown';

/**
 * How the conversation's latest turn started, under the id in hand or its first id. A marked
 * record under either wins; `unknown` when neither has one.
 *
 * @param sessionId - The conversation, by any id it answers to here.
 */
export function turnStart(sessionId: string): TurnStart {
  const ids = [sessionId, primaryOf(sessionId)];
  if (ids.some((id) => starts.get(id) === true)) return 'marked';
  return ids.some((id) => starts.get(id) === false) ? 'clean' : 'unknown';
}

/**
 * Every source the chat's current turn read outside text from (`live-outsider-turns.ts`), under
 * any id the chat answers to here.
 *
 * @param sessionId - The chat, by any id it answers to here.
 */
export function chatReadSources(sessionId: string): readonly ReadMarkSource[] {
  return readSourcesOf(primaryOf(sessionId));
}

/**
 * What the chat's latest turn's marked start is explained by, under any id the chat answers to
 * here: the sources only a recorded carried hold named (`carried-sources.ts`), or `undefined`.
 *
 * @param sessionId - The chat, by any id it answers to here.
 */
export function chatStartSources(sessionId: string): readonly ReadMarkSource[] | undefined {
  return startSourcesOf(primaryOf(sessionId));
}

/**
 * Note that outside words reached a chat from a record that can land at any time, even mid-turn
 * (a computer's room-words record): they name no source, so the chat's set gains an unknown one,
 * and a start a carried hold explained is explained no more (spec `fewer-asks` §8.2).
 *
 * @param sessionId - The chat, by any id it answers to here.
 */
export function noteWordsWithoutSource(sessionId: string): void {
  const chat = primaryOf(sessionId);
  noteWordsJoinedTurn(chat);
  keeper.noteTurnDelivery(chat);
  addEverSources(chat, [UNKNOWN_READ_SOURCE]);
}

/**
 * Note that another chat's message joined this chat's running turn (a steer): the sources its rows
 * carried join the chat's ever-read set, whatever the turn started as, so what the chat sends on
 * still carries them (spec `fewer-asks` §8.2). A hold whose sources were not recorded, or outside
 * words with no hold, joins as an unknown source. A clean sender adds nothing.
 *
 * @param sessionId - The chat whose turn the message joined, by any id it answers to here.
 * @param read - What the message's rows carried (`rowsHoldOf`).
 * @param words - Whether any of its rows carried outside words (`rowsCarryWords`).
 */
export function noteCarryJoinedTurn(
  sessionId: string,
  read: CarriedHoldRead,
  words: boolean
): void {
  if (read === false && !words) return;
  const chat = primaryOf(sessionId);
  noteWordsJoinedTurn(chat);
  addEverSources(chat, typeof read === 'object' ? read.sources : [UNKNOWN_READ_SOURCE]);
}

/**
 * Give a chat that replaces another (a moved room seat) every source the old chat ever took
 * outside words from, or an unknown one when its set was not recorded (spec `fewer-asks` §8.2.1):
 * the new chat is seeded with what the old one said. Its saved record is a copy of the old chat's
 * own. A rename within one chat shares its set.
 *
 * @param from - The chat being replaced, by any id it answers to here.
 * @param to - The chat replacing it.
 */
export function carryEverSources(from: string, to: string): void {
  const [source, target] = [primaryOf(from), primaryOf(to)];
  if (source === target) return;
  carryEverOutside(from, to);
  addEverSources(target, everSourcesOf(source) ?? [UNKNOWN_READ_SOURCE], carriedWithRecord);
}

/**
 * Give a chat that starts with another's summary what the old one ever read, as `carryEverRead`
 * does by first id. Called before {@link carryEverSources}.
 *
 * @param from - The chat being continued, by any id it answers to here.
 * @param to - The chat that continues it.
 */
export function carryReadHistory(from: string, to: string): void {
  carryEverRead(primaryOf(from), primaryOf(to));
}

/**
 * Every source the chat ever took outside text from, this process (`live-outsider-turns.ts`),
 * under any id the chat answers to here, or `undefined` when its set was not recorded.
 *
 * @param sessionId - The chat, by any id it answers to here.
 */
export function chatEverSources(sessionId: string): readonly ReadMarkSource[] | undefined {
  return everSourcesOf(primaryOf(sessionId));
}

/**
 * Whether the conversation's latest turn started marked: `false` only for a start recorded clean.
 *
 * @param sessionId - The conversation, by any id it answers to here.
 * @internal Exported for testing.
 */
export function turnStartedMarked(sessionId: string): boolean {
  return turnStart(sessionId) !== 'clean';
}
