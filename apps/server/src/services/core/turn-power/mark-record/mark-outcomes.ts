/**
 * What a mark cost, on the record (spec `fewer-asks` §5.2–§5.5): one `turn.mark_refused` row each
 * time a gate refuses, reroutes or declines because a turn is marked, and `turn.mark_card` rows for
 * each card a mark raised, when it is asked and again when it is answered. Every row names the
 * turn, the action and its outcome, and links the turn's `turn.marked` rows
 * (`links.markEvents`, {@link markEventsOf}), so the audit log alone says which read cost what.
 *
 * Record only. Nothing here decides anything: every gate refuses or asks exactly as before, and a
 * row that cannot be written changes nothing about the gate's answer.
 *
 * Never stored: the action's arguments. A row names the action by its id and the gate by a fixed
 * word; anything else a caller passes is checked against a narrow pattern and dropped when it
 * does not fit.
 *
 * @module services/core/turn-power/mark-record/mark-outcomes
 */
import { logger } from '../../../../lib/logger.js';
import { markEventsOf, rowSessionOf, turnIdOf } from './mark-record.js';

/** What a gate did because the turn was marked: refused it, sent it elsewhere, or declined it. */
export type MarkRefusalOutcome = 'refused' | 'rerouted' | 'declined';

/** Where a mark-caused card stands: asked, or how a person (or the clock) answered it. */
export type MarkCardOutcome = 'asked' | 'card-granted' | 'card-denied' | 'card-expired';

/**
 * The gates that refuse because a turn is marked, each by one fixed word (spec §5.3). A row names
 * its gate by one of these, never by free text.
 */
export const MARK_GATES = [
  'memory',
  'room-stand-in',
  'room-seat-decline',
  'held-folders',
  'cross-agent-schedule',
  'agent-config',
  'agent-files',
  'max-agent-chats',
  'secret',
  'reseat',
  'page-share',
  'agent-mode',
  'create-extension',
  'turn-usage',
  'grant',
  'todos',
  'local-browser',
  'card-limit',
  'unattended',
  'marketplace',
  'credits',
  'agent-raise',
  'run-history',
  'accounts',
  'never-ask',
  'spin-off-level',
  'spend',
] as const;

/** One gate, by its word. */
export type MarkGate = (typeof MARK_GATES)[number];

/** Why a write back to the one app a turn read still asked (spec §5.4, gap 7). */
export type SameSourceDecline =
  | 'no-level'
  | 'start-not-clean'
  | 'room-note'
  | 'marked-by-another-chat'
  | `other-source:${string}`;

/** An action id or tool name: a name, never an argument. */
const ACTION_PATTERN = /^[\w.:/-]{1,160}$/;

/** A same-source check, as a row may hold it. */
const DECLINE_PATTERN =
  /^(?:no-level|start-not-clean|room-note|marked-by-another-chat|other-source:[a-z-]{1,40})$/;

/** The turn a refusal or card happened in, as the gate knows it. */
interface MarkTurn {
  /** The calling session, by any id it answers to here; absent when the caller named none. */
  sessionId?: string | null;
  /** The agent the turn acts as, from its verified identity, when known. */
  agentPath?: string;
}

/** One row about what a mark cost, as this module hands it to the audit log. */
export type MarkOutcomeRow = {
  /** The session, by its first id, when the caller named one. */
  sessionId?: string;
  /** The agent the turn acts as, when known. */
  agentPath?: string;
  /** `<first session id>#<serial>`, or `null` when this process sent no turn on it. */
  turnId: string | null;
  /** The ids of the turn's `turn.marked` rows at that moment. */
  markEvents: string[];
  /** The action the mark held, by id. */
  action: string;
} & (
  | { kind: 'refusal'; gate: MarkGate; outcome: MarkRefusalOutcome }
  | {
      kind: 'card';
      approvalId: string;
      outcome: MarkCardOutcome;
      sameSourceDecline?: SameSourceDecline;
    }
);

/** Where rows go: the audit log, set at startup (`record/audit/mark-outcome-rows.ts`). */
export type MarkOutcomeSink = (row: MarkOutcomeRow) => void;

let sink: MarkOutcomeSink | undefined;

/**
 * Set where refusal and card rows are written, or `undefined` to write none. Called once at
 * startup, so this module never imports the audit log.
 *
 * @param next - Writes one row.
 */
export function setMarkOutcomeSink(next: MarkOutcomeSink | undefined): void {
  sink = next;
}

/** The turn's fields every row carries: its session, agent, id and mark rows. */
function turnFields(
  turn: MarkTurn
): Pick<MarkOutcomeRow, 'sessionId' | 'agentPath' | 'turnId' | 'markEvents'> {
  const named = typeof turn.sessionId === 'string' && turn.sessionId !== '';
  const sessionId = named ? rowSessionOf(turn.sessionId as string) : undefined;
  return {
    ...(sessionId ? { sessionId } : {}),
    ...(turn.agentPath ? { agentPath: turn.agentPath } : {}),
    turnId: sessionId ? turnIdOf(sessionId) : null,
    markEvents: sessionId ? markEventsOf(turn.sessionId) : [],
  };
}

/** An action id as a row may hold it. */
function actionName(action: string): string {
  return ACTION_PATTERN.test(action) ? action : 'unnamed';
}

/**
 * Write one `turn.mark_refused` row: a gate refused, rerouted or declined an action because the
 * turn was marked. Call it at the refusal, once. Never throws.
 *
 * @param turn - The calling session and agent, as the gate knows them.
 * @param action - The action refused, by id (a capability id or tool name), never its arguments.
 * @param gate - Which gate refused it.
 * @param outcome - What the gate did: `refused` unless it sent the action elsewhere or declined it.
 */
export function recordMarkRefused(
  turn: MarkTurn,
  action: string,
  gate: MarkGate,
  outcome: MarkRefusalOutcome = 'refused'
): void {
  try {
    sink?.({ kind: 'refusal', ...turnFields(turn), action: actionName(action), gate, outcome });
  } catch (err) {
    // The record never costs the gate its answer.
    logger.debug('[mark-record] could not record a mark refusal', { err: String(err) });
  }
}

/** How many asked cards and same-source checks are remembered; the oldest is forgotten first. */
const MEMORY = 10_000;

/** Approval id → the asked card's row, so its answer is written with the same turn and links. */
const askedCards = new Map<string, Omit<MarkOutcomeRow & { kind: 'card' }, 'outcome'>>();

/** `<turn>\u0000<action>` → why a same-source write still asked, for its card's row. */
const declines = new Map<string, SameSourceDecline>();

/** Set a key as the newest, dropping the oldest past the bound. */
function remember<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > MEMORY) map.delete(map.keys().next().value!);
}

/** One key per turn and action, for a decline that waits for its card in that turn. */
function declineKey(sessionId: string, action: string): string {
  const session = rowSessionOf(sessionId);
  return `${turnIdOf(session) ?? session}\u0000${action}`;
}

/**
 * Note why a write back to the one app a turn read still asked (spec §5.4, gap 7), for the card
 * the gate raises next for that action in that turn; `undefined` forgets an earlier one, so a later
 * card never carries a stale reason. Never throws.
 *
 * @param sessionId - The turn's session.
 * @param action - The action that asked, by id.
 * @param decline - The check that failed, or `undefined` when none did this time.
 */
export function noteSameSourceDecline(
  sessionId: string,
  action: string,
  decline: SameSourceDecline | undefined
): void {
  try {
    const key = declineKey(sessionId, action);
    if (decline === undefined || !DECLINE_PATTERN.test(decline)) declines.delete(key);
    else remember(declines, key, decline);
  } catch (err) {
    logger.debug('[mark-record] could not note a same-source decline', { err: String(err) });
  }
}

/**
 * Write the `asked` `turn.mark_card` row for a card a mark raised, and keep it so its answer is
 * written later ({@link settleMarkCard}). Never throws.
 *
 * @param turn - The calling session and agent, as the gate knows them.
 * @param action - The action the card asks about, by id.
 * @param approvalId - The card's approval id.
 */
export function recordMarkCard(turn: MarkTurn, action: string, approvalId: string): void {
  try {
    const fields = turnFields(turn);
    const key = fields.sessionId ? declineKey(fields.sessionId, action) : undefined;
    const decline = key ? declines.get(key) : undefined;
    if (key) declines.delete(key);
    const card = {
      kind: 'card' as const,
      ...fields,
      action: actionName(action),
      approvalId,
      ...(decline ? { sameSourceDecline: decline } : {}),
    };
    remember(askedCards, approvalId, card);
    sink?.({ ...card, outcome: 'asked' });
  } catch (err) {
    logger.debug('[mark-record] could not record a mark card', { err: String(err) });
  }
}

/** How each answer a card can end with is recorded. */
const ANSWERS = {
  granted: 'card-granted',
  denied: 'card-denied',
  expired: 'card-expired',
} as const satisfies Record<string, MarkCardOutcome>;

/**
 * Write the answer to a card a mark raised: granted, denied or expired. A card no mark raised,
 * or one asked before a restart, writes nothing. Called once per answer, from where every card's
 * ending passes (`core/approvals/approval-settle.ts`, wired at startup). Never throws.
 *
 * @param approvalId - The card's approval id.
 * @param outcome - How it ended.
 */
export function settleMarkCard(approvalId: string, outcome: string): void {
  try {
    const card = askedCards.get(approvalId);
    if (!card || !Object.hasOwn(ANSWERS, outcome)) return;
    askedCards.delete(approvalId);
    sink?.({ ...card, outcome: ANSWERS[outcome as keyof typeof ANSWERS] });
  } catch (err) {
    logger.debug('[mark-record] could not record a mark card answer', { err: String(err) });
  }
}

/**
 * Forget every asked card and noted decline.
 *
 * @internal Exported for testing only — the record outlives one test.
 */
export function resetMarkOutcomes(): void {
  askedCards.clear();
  declines.clear();
}
