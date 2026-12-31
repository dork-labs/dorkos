/**
 * Whether one issue or comment write needs no card, decided for a real call: the rule in
 * `team-issue-writes.ts` on what the connector preflight read and what the server's own records say
 * about the turn right now.
 *
 * {@link teamWriteAnswer} is the one function both gates ask: DorkOS's own
 * (`capabilities/permission-enforcement.ts`, through `connector-write-gate.ts`) and a runtime's own
 * card (`should-ask.ts` `allowanceCardCheck`). They read the same facts, so they cannot disagree.
 *
 * What the preflight reads is in {@link TeamWriteRead}: the app, operation and class come from the
 * stored revision, never from the call. Everything about the turn is read here, at the moment of
 * the decision: who made the agent, whether a person can answer and who started the chain. A fact
 * that can't be read asks.
 *
 * DorkOS's gate is the last one before the write is sent, so it saves the write's record
 * (`team-write-records.ts`) as it lets it through. A runtime's gate only checks that a record can
 * be saved, and hands the call on.
 *
 * @module services/core/prompts/team-write-decision
 */
import { strictestOrigin, type ChainOrigin } from '@dorkos/shared/turn-start-carries';
import type { MarkCardFacts } from '../turn-power/mark-record/mark-outcomes.js';
import {
  teamIssueWriteChanges,
  teamIssueWriteWhy,
  type TeamIssueWriteWhy,
} from './team-issue-writes.js';
import { canRecordWrite, openUnaskedWrite } from './team-write-records.js';
import { turnYesStands } from './team-write-turn-yes.js';
import {
  carriedSourceKey,
  chainOriginOf,
  chatEverSources,
  lastTurnLevelOf,
  originRecordOf,
  ownerMadeAgentAt,
  turnHasNobodyToAsk,
  turnStartedAs,
} from './turn-facts.js';

/** What the connector preflight read about one write, for this rule. */
export interface TeamWriteRead {
  /** The app the stored revision belongs to, e.g. `linear`. */
  readonly toolkit: string;
  /** The stored revision's operation name. */
  readonly slug: string;
  /** The stored class of the revision. */
  readonly classification: 'read' | 'write' | 'destructive';
  /** The names of the call's arguments, never their values. */
  readonly argumentNames: readonly string[];
  /** The issue or comment it changes, when the call names one that looks like one. */
  readonly target?: string;
  /** Whether the owner's confirmation counts for this connection right now. */
  readonly confirmed: boolean;
  /** Whether anything it is checked against is synced elsewhere; `undefined` when unread. */
  readonly synced: boolean | undefined;
}

/** The preflight's facts, plus what its authority binding proves. */
export interface TeamWriteGateFacts extends TeamWriteRead {
  /** The connection the preflight authorized. */
  readonly connectionId: string;
  /** The agent the authorization resolved. */
  readonly agentId: string | undefined;
  /** The chat the authorization resolved. */
  readonly sessionId: string | undefined;
  /** The binding's digest: the same call at both gates. */
  readonly digest: string;
}

/** One call, as a gate holds it. */
export interface TeamWriteCall {
  /** The action, by id. */
  readonly action: { readonly id: string };
  /** The calling agent's verified identity, if any. */
  readonly identity?: { readonly agentPath: string; readonly displayName?: string };
  /** The calling session, when the surface verified one. */
  readonly sessionId?: string;
  /** The turn a turn-bound runtime principal names, when the surface verified one. */
  readonly principalTurn?: { readonly sessionId: string; readonly agentPath: string };
  /** What the preflight read, when it was a connected-app call. */
  readonly teamWrite?: TeamWriteGateFacts;
}

/** Every chat a call names, once each: the binding's first, the session's and the principal's. */
export function chatsOf(call: TeamWriteCall): string[] {
  const named = [call.teamWrite?.sessionId, call.sessionId, call.principalTurn?.sessionId];
  return [...new Set(named.filter((id): id is string => typeof id === 'string' && id !== ''))];
}

/**
 * Who started the chain a call's turn belongs to: the strictest answer of every chat it names, and
 * `unknown` when it names none.
 *
 * @param call - The call.
 */
function originOfCall(call: TeamWriteCall): ChainOrigin {
  const chats = chatsOf(call);
  return chats.length === 0 ? 'unknown' : strictestOrigin(chats.map(chainOriginOf));
}

/**
 * What the audit log says of a connected-app write that asked: who and what started its turn, and
 * the app and operation from the stored revision. Nothing for any other call, and never an argument.
 *
 * @param call - The call.
 */
export function causeOfCall(call: TeamWriteCall): MarkCardFacts {
  if (!call.teamWrite) return {};
  const chats = chatsOf(call);
  const startedBy = originOfCall(call);
  const unplaced = chats.filter((chat) => chainOriginOf(chat) === 'unknown');
  const forHistory =
    startedBy === 'unknown' &&
    unplaced.length > 0 &&
    unplaced.every((chat) => originRecordOf(chat)?.forHistory === true);
  const startedAs = chats.map(turnStartedAs).find((as) => as !== undefined);
  return {
    startedBy,
    ...(forHistory ? { unknownForHistory: true } : {}),
    ...(startedAs ? { startedAs } : {}),
    app: call.teamWrite.toolkit,
    operation: call.teamWrite.slug,
  };
}

/** Whether every agent the call names is one the owner made. */
function madeByOwner(call: TeamWriteCall): boolean {
  const homes = [call.identity?.agentPath, call.principalTurn?.agentPath].filter(
    (home): home is string => home !== undefined
  );
  return homes.length > 0 && homes.every(ownerMadeAgentAt);
}

/** Whether a person can answer a card in every chat the call names; `undefined` when unrecorded. */
function personCanAnswer(call: TeamWriteCall): boolean | undefined {
  const chats = chatsOf(call);
  if (chats.length === 0 || chats.some((chat) => lastTurnLevelOf(chat) === undefined)) {
    return undefined;
  }
  return !chats.some(turnHasNobodyToAsk);
}

/**
 * Why the rule answers as it does for a call, taking its sources as saved. The preflight asks this
 * before it spends a read on the sync state; {@link teamWriteAnswer} is the decision.
 *
 * @param call - The call.
 */
export function teamWriteWhyNow(call: TeamWriteCall): TeamIssueWriteWhy {
  const write = call.teamWrite;
  if (!write) return 'not-covered';
  return teamIssueWriteWhy({
    actionId: call.action.id,
    toolkit: write.toolkit,
    slug: write.slug,
    classification: write.classification,
    argumentNames: write.argumentNames,
    ownerMade: madeByOwner(call),
    personCanAnswer: personCanAnswer(call),
    ownerConfirmed: write.confirmed,
    chainOrigin: originOfCall(call),
    approvedThisTurn: turnYesStands(chatsOf(call)[0], write.connectionId),
    synced: write.synced,
    sourcesSaved: true,
  });
}

/**
 * The decision for one call, at either gate: `allowed` only when the rule allows it and the write's
 * record, with every source the chat ever read, is saved (DorkOS's gate) or can be (a runtime's).
 *
 * @param call - The call.
 * @param gate - Which gate asks.
 */
export function teamWriteAnswer(
  call: TeamWriteCall,
  gate: 'runtime' | 'dorkos'
): TeamIssueWriteWhy {
  const why = teamWriteWhyNow(call);
  if (why !== 'allowed') return why;
  const saved = gate === 'dorkos' ? saveRecord(call) : canRecordWrite();
  return saved ? 'allowed' : 'sources-not-saved';
}

/** Every source the call's chats ever read, one key each; `unknown` for a set nobody recorded. */
function everReadBy(call: TeamWriteCall): string[] {
  const keys = chatsOf(call).flatMap((chat) =>
    (chatEverSources(chat) ?? [{ kind: 'unknown' as const }]).map(carriedSourceKey)
  );
  return [...new Set(keys)];
}

/** Save one allowed write's record; `false` when it can't be, or when a fact it needs is missing. */
function saveRecord(call: TeamWriteCall): boolean {
  const write = call.teamWrite!;
  const targetKind = teamIssueWriteChanges(write.toolkit, write.slug);
  const { agentId, sessionId } = write;
  if (!targetKind || !agentId || !sessionId) return false;
  const agentPath = call.identity?.agentPath ?? call.principalTurn?.agentPath;
  const chainOrigin = originOfCall(call);
  return openUnaskedWrite(
    {
      app: write.toolkit.toLowerCase(),
      connectionId: write.connectionId,
      agentId,
      ...(agentPath ? { agentPath } : {}),
      sessionId,
      operation: write.slug,
      targetKind,
      ...(write.target ? { target: write.target } : {}),
      argumentNames: write.argumentNames,
      chainOrigin,
      originInferred: chatsOf(call).some((c) => originRecordOf(c)?.history === 'inferred'),
      sources: everReadBy(call),
    },
    write.digest,
    call.identity?.displayName
  );
}
