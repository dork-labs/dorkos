/**
 * Whether DorkOS asks a person before an agent acts, for each prompt kind in the registry
 * (`./prompt-kinds.ts`). One function, {@link shouldAsk}, decides every kind,
 * so a kind's rule lives in one place and its Activity line is written the same way each time.
 *
 * ## `connector.write.marked-same-source` (DOR-4794, Security's threat read of 2026-11-19)
 *
 * Every read through a connected app marks its turn (DOR-3969), and a marked turn asks before a
 * connected-app write. So an agent that reads a tracker and then updates it asked every time. A
 * turn whose ONLY outside words came from app C cannot carry anyone's words anywhere new by
 * writing back to C: they are already there. So such a write is allowed with no card when all of
 * these hold, and asks otherwise:
 *
 * - the action is `connectors.execute_write`, and the preflight read it as `write` class (never
 *   `destructive`, never a read whose tier was raised);
 * - C is an app on `WRITES_BACK_TOOLKITS` (Linear today), whose writes stay in the team's own
 *   workspace: checked here as well as where the switch is read, so a send never qualifies;
 * - the person turned the kind's switch on for C (`writes-back-store.ts`), which no agent can do;
 * - every turn the call names (its session, and the runtime principal's turn) is either unmarked
 *   or has every outsider mark explained by a recorded read of C: it started clean, it carries no
 *   room-turn note, its level is its own, and every source its reads recorded is C or one the owner
 *   trusts for the writing agent at the time of the call (`source-blocks.ts`). A mark no read
 *   explains (one carried from another conversation, or a read that named no source) is recorded
 *   as an unknown source, so it asks (Security's ruling, Nov 19). A read the "Outside text"
 *   switch let through made no mark but still holds this write, so it is judged too, on every
 *   source the chat ever read (`writeBackHold`).
 *
 * ### Fails closed
 *
 * Sources live in memory beside the read record only (`live-outsider-turns.ts`). A mark a turn
 * started with (a carried mark, a continuation, a network hold, a stranger's message) has no
 * source, so the turn does not count as started clean, and asks. A restart forgets every source,
 * and a caller that names no turn (an external `/mcp` client) never qualifies. Sends elsewhere,
 * the destructive cancel window, the spend ask and every raise are untouched.
 *
 * ## `connector.write.agent-allowance` (DOR-5645)
 *
 * A Linear write by an agent a person let change issues there unasked: the rule is in
 * `agent-allowance.ts`. {@link connectorWriteAnswer} asks both connector kinds, for the DorkOS
 * gate's card; {@link allowanceAllows} asks the allowance alone, for a runtime's own gate before
 * the tool runs and for an archive's cancel window, on the tool's own preflight.
 *
 * @module services/core/prompts/should-ask
 */
import { PROMPT_KINDS, type PromptDecision, type PromptKindKey } from './prompt-kinds.js';
import { sessionPath } from '@dorkos/shared/session-link';
import type { ActivityService } from '../../record/activity/activity-service.js';
import {
  everSourceKeysOf,
  noteSameSourceDecline,
  recordCarriedWriteBack,
  writeBackHold,
} from '../turn-power/marks-from.js';
import type { ConnectorGateFacts } from './connector-gate-facts.js';
import { writesBackSupported } from './writes-back-toolkits.js';
import {
  ALLOWANCE_ARCHIVE_ACTION,
  ALLOWANCE_WRITE_ACTION,
  allowanceWhy,
  recordAllowance,
  setAllowanceActivity,
  type AgentAllowanceFacts,
  type AllowanceWhy,
} from './agent-allowance.js';
import { connectorGateFacts } from './connector-gate-facts.js';
import type { CapabilityPreflightResult } from '../capabilities/registry.js';
import type { ServerPrincipalProof } from '../connections-lease/index.js';
import type { AgentAllowanceTool } from '@dorkos/shared/connector-agent-allowance-schemas';
import { chatsOf, teamWriteAnswer, type TeamWriteCall } from './team-write-decision.js';
import { setUnaskedWriteActivity } from './team-write-records.js';
import type { AppRowCall } from './app-row-decision.js';
import { noteHandedOn } from './team-write-turn-yes.js';
import { turnReadOutsideWords } from './turn-facts.js';

export type { ConnectorGateFacts } from './connector-gate-facts.js';

/** The one action a same-source write can be. */
const SAME_SOURCE_WRITE_ACTION = 'connectors.execute_write';

/** The call a same-source write is decided on, as the permission gate holds it. */
export interface SameSourceWriteFacts extends ConnectorGateFacts {
  /** The action, by id. */
  action: { id: string };
  /** The calling agent's verified identity, if any. */
  identity?: { agentPath: string; displayName?: string };
  /** The calling session, when the surface verified one. */
  sessionId?: string;
  /** The turn a turn-bound runtime principal names, when the surface verified one. */
  principalTurn?: { sessionId: string; agentPath: string };
}

/** What each prompt kind is decided on. */
interface PromptKindFacts {
  /** A connected-app write in a marked turn. */
  'connector.write.marked-same-source': SameSourceWriteFacts;
  /** A Linear write by an agent a person let change issues there unasked. */
  'connector.write.agent-allowance': AgentAllowanceFacts;
  /** An issue or comment write by an agent the owner made; `team-write-decision.ts` decides it. */
  'connector.write.team-issue': TeamWriteCall;
}

/** Why a kind answered as it did, for logs and tests; never shown to a person. */
type ShouldAskWhy =
  | 'unknown-kind'
  | 'not-this-kind'
  | 'not-write-class'
  | 'unsupported-app'
  | 'switch-off'
  | 'no-verified-turn'
  | 'marked-by-something-else'
  | 'not-marked'
  | 'only-this-app'
  | AllowanceWhy;

/** A kind's answer for one call. */
interface ShouldAskAnswer {
  /** Ask a person, go ahead without asking, or refuse. */
  readonly decision: PromptDecision;
  /** Why. */
  readonly why: ShouldAskWhy;
}

/**
 * Whether DorkOS asks a person before this call, for one prompt kind. An `allow` writes the
 * kind's Activity line (`auditKind`), since no card was shown. Call it only where the kind's card
 * would otherwise be shown. A key the registry doesn't hold asks: fails closed.
 *
 * @param kind - The prompt kind.
 * @param facts - What the call is decided on, from what the server verified.
 * @returns The decision, and why.
 * @internal Exported for testing.
 */
export function shouldAsk<K extends PromptKindKey>(
  kind: K,
  facts: PromptKindFacts[K]
): ShouldAskAnswer {
  if (!Object.prototype.hasOwnProperty.call(PROMPT_KINDS, kind)) {
    return { decision: 'ask', why: 'unknown-kind' };
  }
  if (kind === 'connector.write.agent-allowance') {
    const allowanceFacts = facts as AgentAllowanceFacts;
    const why = allowanceWhy(allowanceFacts);
    recordAllowance(allowanceFacts, why, PROMPT_KINDS[kind].auditKind);
    return { decision: why === 'allowed' ? 'allow' : PROMPT_KINDS[kind].default, why };
  }
  // The team-writes kind has its own decision (`team-write-decision.ts`); asked here, it asks.
  if (!isSameSourceKind(kind)) return { decision: 'ask', why: 'unknown-kind' };
  const why = sameSourceWhy(facts as SameSourceWriteFacts);
  // The gate calls this only where its card would show, so a call whose named turns are all clean
  // means the gate was marked through something it can't name (the agent's other running turns):
  // `not-marked` keeps the kind's default with the rest (Security, DOR-4794 Should 1).
  if (why !== 'only-this-app') return { decision: PROMPT_KINDS[kind].default, why };
  recordAllowed(kind, facts as SameSourceWriteFacts);
  recordCarriedPasses(facts as SameSourceWriteFacts);
  return { decision: 'allow', why };
}

/**
 * The DorkOS gate's answer for a connected-app write it would card: `allow` when either connector
 * kind lets it through (a write back to the one app the turn read, or an agent's allowance), the
 * kinds' default otherwise. Each kind writes its own Activity line.
 *
 * @param facts - What the call is decided on, from what the server verified.
 */
export function connectorWriteAnswer(
  facts: SameSourceWriteFacts & AgentAllowanceFacts
): PromptDecision {
  if (shouldAsk('connector.write.marked-same-source', facts).decision === 'allow') return 'allow';
  // An archive is decided at its cancel window, which skips this gate when it allows.
  if (facts.action.id !== ALLOWANCE_WRITE_ACTION) return 'ask';
  return shouldAsk('connector.write.agent-allowance', facts).decision;
}

/** The two tools an allowance covers calls of: a write, or a destructive call (an archive). */
export type AllowanceTool = AgentAllowanceTool;

/**
 * Whether an agent's allowance lets one call through unasked, decided on the tool's own preflight
 * result by the same rule at every gate.
 *
 * @param tool - The tool the call runs: the write tool, or the destructive tool for an archive.
 * @param preflight - That tool's preflight for this exact call, as the agent in this turn.
 * @param identity - The calling agent, for the Activity line.
 * @param gate - `runtime` or `probe` for a runtime's own gate, asked before the tool runs
 *   (`AgentAllowanceFacts.gate`); absent for DorkOS's.
 */
export function allowanceAllows(
  tool: AllowanceTool,
  preflight: CapabilityPreflightResult,
  identity?: { agentPath: string; displayName?: string },
  gate?: 'runtime' | 'probe'
): boolean {
  const { allowance } = connectorGateFacts(preflight);
  const facts = {
    action: { id: tool },
    ...(gate ? { gate } : {}),
    ...(identity ? { identity } : {}),
    ...(allowance ? { allowance } : {}),
  };
  return shouldAsk('connector.write.agent-allowance', facts).decision === 'allow';
}

/**
 * The answer a runtime's own gate asks before its card (`runtimes/allowance-card.ts`): the tool's
 * own preflight, then the two decisions DorkOS's gate makes on it: the owner's team-writes rule
 * ({@link teamWriteAnswer}) and {@link allowanceAllows}. Boot wires it with the real preflight.
 *
 * A chain the server can't place skips the runtime's card too, because DorkOS's own card asks for
 * it and one yes there covers the turn. Every call skipped on the rule is handed on
 * (`team-write-turn-yes.ts`), so DorkOS's gate asks if the rule answers differently by then.
 *
 * @param preflight - Runs the tool's own preflight for one call, as the turn's principal.
 * @param principalTurnOf - The turn a proven principal names (`connectors/principal/`).
 * @param rowTakesCall - Whether a saved connected-app row decides the call (`app-row-decision.ts`).
 */
export function allowanceCardCheck(
  preflight: (
    principal: ServerPrincipalProof,
    tool: AllowanceTool | 'connectors.execute_read',
    input: unknown
  ) => Promise<CapabilityPreflightResult>,
  principalTurnOf: (principal: ServerPrincipalProof) => Pick<TeamWriteCall, 'principalTurn'>,
  rowTakesCall: (call: AppRowCall) => Promise<boolean> = async () => false
): (
  principal: ServerPrincipalProof,
  tool: AllowanceTool | 'connectors.execute_read',
  input: unknown,
  agent?: { agentPath: string; displayName?: string }
) => Promise<boolean> {
  // An archive's cancel-window step always decides it again and writes its line: this one is silent.
  return async (principal, tool, input, agent) => {
    const result = await preflight(principal, tool, input);
    const facts = connectorGateFacts(result);
    const { teamWrite } = facts;
    // A saved connected-app row decides the call whatever these rules say, and it covers reads.
    const called = {
      ...facts,
      ...(agent ? { identity: agent } : {}),
      ...principalTurnOf(principal),
    };
    if (await rowTakesCall(called)) return true;
    if (tool === 'connectors.execute_read') return false;
    const write = {
      action: { id: tool },
      ...(agent ? { identity: agent } : {}),
      ...principalTurnOf(principal),
      ...(teamWrite ? { teamWrite } : {}),
    };
    const why = teamWriteAnswer(write, 'runtime');
    const gate = tool === ALLOWANCE_ARCHIVE_ACTION ? 'probe' : 'runtime';
    if (why !== 'allowed' && allowanceAllows(tool, result, agent, gate)) return true;
    if (!teamWrite || (why !== 'allowed' && why !== 'unplaced-chain')) return false;
    noteHandedOn(teamWrite.digest, chatsOf(write)[0]);
    return true;
  };
}

/** Whether a key is the same-source kind, the only one this module decides today. */
function isSameSourceKind(kind: string): kind is 'connector.write.marked-same-source' {
  return kind === 'connector.write.marked-same-source';
}

/** Every turn the call names: its session, and the runtime principal's turn. */
function namedTurns(facts: SameSourceWriteFacts): { sessionId: string; agentPath?: string }[] {
  return [
    ...(facts.sessionId
      ? [{ sessionId: facts.sessionId, agentPath: facts.identity?.agentPath }]
      : []),
    ...(facts.principalTurn ? [facts.principalTurn] : []),
  ];
}

/**
 * The `write-back-carried` row for each marked turn an allowed write passed on a carried hold
 * (Security's carried write-back ruling): the hop the owner's exemption was kept across.
 */
function recordCarriedPasses(facts: SameSourceWriteFacts): void {
  const same = facts.sameSource;
  if (!same) return;
  for (const turn of namedTurns(facts)) {
    if (!turnReadOutsideWords(turn.sessionId, turn.agentPath)) continue;
    recordCarriedWriteBack(turn.sessionId, turn.agentPath, same.connectionId, same.toolkit);
  }
}

/** Why a same-source write is allowed, or what keeps it asking. */
function sameSourceWhy(facts: SameSourceWriteFacts): ShouldAskWhy {
  // A reason an earlier call noted never rides a later card (spec §5.4).
  if (facts.sessionId) noteSameSourceDecline(facts.sessionId, facts.action.id, undefined);
  const same = facts.sameSource;
  if (facts.action.id !== SAME_SOURCE_WRITE_ACTION) return 'not-this-kind';
  if (same?.classification !== 'write') return 'not-write-class';
  // The app list again, whatever the switch fact says: an app whose writes are sends always asks.
  if (!writesBackSupported(same.toolkit)) return 'unsupported-app';
  if (same.writesBackUnasked !== true) return 'switch-off';
  const turns = namedTurns(facts);
  if (turns.length === 0) return 'no-verified-turn';
  // A start a carried hold explains passes here alone (spec `fewer-asks` §8.2), and a source the
  // owner trusts for this agent now passes beside C (§8.2.1 option 1). A read the "Outside text"
  // switch let through holds this write too (§7.1, D9), so it is judged with the marks.
  const holds = turns.map((t) => writeBackHold(t.sessionId, same.connectionId, t.agentPath));
  if (holds.every((hold) => hold === 'none')) return 'not-marked';
  for (const hold of holds) {
    if (hold === 'none' || hold === 'passes') continue;
    // The failing check rides the card this call raises next, on its audit row (spec §5.4).
    if (facts.sessionId) noteSameSourceDecline(facts.sessionId, facts.action.id, hold);
    return 'marked-by-something-else';
  }
  return 'only-this-app';
}

/** Where the Activity line goes; wired at boot. */
let activity: Pick<ActivityService, 'emit'> | undefined;

/**
 * Wire the Activity trail an `allow` writes its line to. Called once at boot; `undefined` in tests.
 *
 * @param next - The Activity service, or `undefined` to drop it.
 */
export function setShouldAskActivity(next: Pick<ActivityService, 'emit'> | undefined): void {
  activity = next;
  setAllowanceActivity(next);
  setUnaskedWriteActivity(next);
}

/** The one Activity line for a call a kind let through. Never throws, never names arguments. */
function recordAllowed(kind: PromptKindKey, facts: SameSourceWriteFacts): void {
  if (!activity) return;
  const who = facts.identity?.displayName ?? 'An agent';
  const chat = facts.sessionId ?? facts.principalTurn?.sessionId;
  const agentPath = facts.identity?.agentPath ?? facts.principalTurn?.agentPath;
  const connectionId = facts.sameSource?.connectionId;
  void activity.emit({
    actorType: 'agent',
    ...(agentPath ? { actorId: agentPath } : {}),
    actorLabel: who,
    category: 'agent',
    eventType: PROMPT_KINDS[kind].auditKind,
    resourceType: 'connection',
    ...(connectionId ? { resourceId: connectionId } : {}),
    resourceLabel: 'Change something in a connected app',
    summary:
      `${who} changed something in a connected app without asking, ` +
      'because you let agents write back to it',
    ...(chat ? { linkPath: sessionPath({ session: chat }) } : {}),
    metadata: {
      promptKind: kind,
      actionId: facts.action.id,
      ...(connectionId ? { connectionId } : {}),
      ...(agentPath ? { agentPath } : {}),
      ...(chat ? { sessionId: chat, sources: everSourceKeysOf(chat) } : {}),
    },
  });
}
