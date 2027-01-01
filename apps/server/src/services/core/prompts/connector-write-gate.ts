/**
 * DorkOS's own gate for a connected-app write: whether it raises a card, and what the card's record
 * says. The permission gate (`capabilities/permission-enforcement.ts`) asks it for every action
 * with no permission area of its own.
 *
 * The owner's team-writes rule is asked first (`team-write-decision.ts`), then the two kinds that
 * let a marked turn's write through (`should-ask.ts` `connectorWriteAnswer`), so a write passes on
 * one of them and leaves one Activity line.
 *
 * A call a runtime's own gate handed on (`team-write-turn-yes.ts`) showed no card there, so here it
 * passes on the team-writes rule alone and asks otherwise, in every turn.
 *
 * @module services/core/prompts/connector-write-gate
 */
import { TEAM_WRITE_WHY, type TeamWriteWhy } from '@dorkos/shared/approval-schemas';
import type { MarkCardFacts } from '../turn-power/mark-record/mark-outcomes.js';
import type { AgentAllowanceFacts } from './agent-allowance.js';
import { connectorWriteAnswer, type SameSourceWriteFacts } from './should-ask.js';
import type { TeamIssueWriteWhy } from './team-issue-writes.js';
import { causeOfCall, chatsOf, teamWriteAnswer } from './team-write-decision.js';
import { wasHandedOn, type CoveredTurn } from './team-write-turn-yes.js';

// What the preflight read of a call, for the gate that asks {@link connectorWriteCard} with it.
export { connectorGateFacts } from './connector-gate-facts.js';
// The owner's connected-app rows, which the permission gate asks first.
export { appRowDecision, takeHandedOnRowCall } from './app-row-decision.js';

/**
 * The reason a card gives, or `undefined` for one that stays unsaid. A card never tells a chain
 * somebody outside the team started from one the server can't place; the record does
 * ({@link MarkCardFacts.startedBy}).
 */
function saidWhy(why: TeamIssueWriteWhy): TeamWriteWhy | undefined {
  if (why === 'stranger-chain') return 'unplaced-chain';
  return TEAM_WRITE_WHY.find((said) => said === why);
}

/** What the permission a raised card resolves to carries, beside its area and state. */
export interface ConnectorWriteCard extends MarkCardFacts {
  /** Set when the card is there because the turn read words from outside the team. */
  forOutsideWords?: true;
  /**
   * Set with `forOutsideWords` when the mark is the only reason the call asks: unmarked, it would
   * have run. It says which kind of gate asked, as this call was decided: `kept`, one the Outside
   * text switch never lifts, or `switch`, one that follows it. For what the card may offer
   * (spec `fewer-asks` §8.4); no gate reads it.
   */
  markAlone?: 'kept' | 'switch';
  /** Set when a yes also covers this connection for the rest of the chat's turn. */
  readonly coversTurn?: CoveredTurn;
  /** Set when the connected-app rows let the call run, so its grant is bound to this one call. */
  readonly appRowAllows?: true;
  /** Set when the connected-app rows make the call ask, so a read raises a card too. */
  readonly appRowAsks?: true;
}

/**
 * What DorkOS's card for this call carries, or `undefined` when no person is asked.
 *
 * @param call - What the permission gate holds of the call.
 * @param marked - Whether the turn's outside words make this action ask.
 * @param markAlone - The kind of gate the mark raised, for a call that runs in an unmarked turn.
 */
export function connectorWriteCard(
  call: SameSourceWriteFacts & AgentAllowanceFacts,
  marked: boolean,
  markAlone?: ConnectorWriteCard['markAlone']
): ConnectorWriteCard | undefined {
  const why = teamWriteAnswer(call, 'dorkos');
  if (why === 'allowed') return undefined;
  const chat = chatsOf(call)[0];
  // A write whose record can't be saved asks in every turn, so none goes out unrecorded.
  const mustAsk = why === 'sources-not-saved' || (why !== 'not-covered' && wasHandedOn(chat));
  if (!mustAsk && (!marked || connectorWriteAnswer(call) === 'allow')) return undefined;
  const connectionId = call.teamWrite?.connectionId;
  const said = saidWhy(why);
  return {
    ...(marked ? { forOutsideWords: true } : {}),
    ...(marked && !mustAsk && markAlone ? { markAlone } : {}),
    ...(said ? { teamWriteWhy: said } : {}),
    ...causeOfCall(call),
    ...(why === 'unplaced-chain' && chat && connectionId
      ? { coversTurn: { chat, connectionId } }
      : {}),
  };
}
