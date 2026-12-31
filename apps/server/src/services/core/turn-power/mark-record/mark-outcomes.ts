/**
 * What a mark cost, on the record (spec `fewer-asks` §5.2–§5.5): one `turn.mark_refused` row each
 * time a gate refuses, reroutes or declines because a turn is marked, and `turn.mark_card` rows for
 * each card a mark raised (and each connected-app write's, marked or not), when it is asked and
 * again when it is answered, and
 * `turn.mark_pending_edit` rows for a memory edit that waits for a clean turn (§8.3). Every row
 * names the turn, the action and its outcome, and links the turn's `turn.marked` rows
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
import type { TeamWriteWhy } from '@dorkos/shared/approval-schemas';
import type { ChainOrigin } from '@dorkos/shared/turn-start-carries';
import { logger } from '../../../../lib/logger.js';
import { markEventsOf, rowSessionOf, turnIdOf } from './mark-record.js';

/** What a gate did because the turn was marked: refused it, sent it elsewhere, or declined it. */
export type MarkRefusalOutcome = 'refused' | 'rerouted' | 'declined';

/** Where a mark-caused card stands: asked, or how a person (or the clock) answered it. */
type MarkCardOutcome = 'asked' | 'card-granted' | 'card-denied' | 'card-expired';

/**
 * The gates that refuse because a turn is marked, each by one fixed word (spec §5.3), and
 * `unmarked-read`: a read refused because its turn could not be marked for it. A row names its gate
 * by one of these, never by free text.
 */
export type MarkGate =
  | 'memory'
  | 'room-stand-in'
  | 'room-raise'
  | 'beat-note'
  | 'notify-target'
  | 'room-outside-post'
  | 'room-seat-decline'
  | 'held-folders'
  | 'cross-agent-schedule'
  | 'agent-config'
  | 'agent-files'
  | 'max-agent-chats'
  | 'secret'
  | 'reseat'
  | 'page-share'
  | 'agent-mode'
  | 'create-extension'
  | 'turn-usage'
  | 'grant'
  | 'todos'
  | 'local-browser'
  | 'card-limit'
  | 'unattended'
  | 'credits'
  | 'agent-raise'
  | 'run-history'
  | 'accounts'
  | 'never-ask'
  | 'unmarked-read'
  | 'spin-off-level'
  | 'spend';

/** Why a write back to the one app a turn read still asked (spec §5.4, gap 7). */
export type SameSourceDecline =
  | 'no-level'
  | 'start-not-clean'
  | 'room-note'
  | 'marked-by-another-chat'
  | 'let-through-elsewhere'
  | 'sources-unrecorded'
  | `other-source:${string}`;

/** What the gate knows of a card beyond its turn, kept on both of its rows. */
export interface MarkCardFacts {
  /** Why a team issue or comment write asked, as its card says it. */
  readonly teamWriteWhy?: TeamWriteWhy;
  /** Who started the chain the turn belongs to. On the rows only: a card never says it. */
  readonly startedBy?: ChainOrigin;
  /** Set when that is `unknown` only because nothing recorded what the chat ran before. */
  readonly unknownForHistory?: true;
  /** What started the turn when no message did. */
  readonly startedAs?: 'schedule' | 'heartbeat';
  /** The app a connected-app write goes to, and its operation's name, as DorkOS stored them. */
  readonly app?: string;
  readonly operation?: string;
}

/** An action id or tool name: a name, never an argument. */
const ACTION_PATTERN = /^[\w.:/-]{1,160}$/;

/** An app's or operation's name, as a row may hold it. */
const APP_NAME_PATTERN = /^[\w-]{1,160}$/;

/** A same-source check, as a row may hold it. */
const DECLINE_PATTERN =
  /^(?:no-level|start-not-clean|room-note|marked-by-another-chat|let-through-elsewhere|sources-unrecorded|other-source:[a-z-]{1,40})$/;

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
  | ({
      kind: 'card';
      approvalId: string;
      outcome: MarkCardOutcome;
      /** Set on a connected-app write's card that no mark raised. */
      unmarked?: true;
      sameSourceDecline?: SameSourceDecline;
    } & MarkCardFacts)
  | {
      kind: 'pending-edit';
      pendingEdit: string;
      outcome: PendingEditOutcome;
      reason?: PendingEditDropReason;
    }
);

/** Where a memory edit a marked turn left stands (spec §8.3): waiting, applied, or dropped. */
export type PendingEditOutcome = 'queued' | 'applied' | 'dropped';

/** Why a pending edit was dropped: the agent chose to, or the note it changed is gone. */
export type PendingEditDropReason = 'agent' | 'no-match';

/** A pending edit's id, as a row may hold it. */
const PENDING_EDIT_PATTERN = /^pe-[0-9a-f]{8}$/;

/** A `turn.marked` row id, as a row may link it. */
const MARK_EVENT_PATTERN = /^[\w:.-]{1,80}$/;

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

/**
 * Write one `turn.mark_pending_edit` row (spec `fewer-asks` §8.3, condition 3): a memory edit a
 * marked turn asked for was queued, or the agent's clean turn applied or dropped it. A queued row
 * links the marked turn's own rows; an applied or dropped one links the rows the edit kept, so
 * both ends name the same reads. Never throws.
 *
 * @param turn - The turn the edit was queued, applied or dropped in.
 * @param action - The memory action, by id (`memory.write:replace`), never its text.
 * @param pendingEdit - The pending edit's id.
 * @param outcome - What happened to it.
 * @param opts - The marked turn's row ids (applied or dropped) and why it was dropped.
 */
export function recordPendingMemoryEdit(
  turn: MarkTurn,
  action: string,
  pendingEdit: string,
  outcome: PendingEditOutcome,
  opts: { markEvents?: readonly string[]; reason?: PendingEditDropReason } = {}
): void {
  try {
    if (!PENDING_EDIT_PATTERN.test(pendingEdit)) return;
    const fields = turnFields(turn);
    const markEvents = opts.markEvents
      ? opts.markEvents.filter((id) => MARK_EVENT_PATTERN.test(id))
      : fields.markEvents;
    sink?.({
      kind: 'pending-edit',
      ...fields,
      markEvents,
      action: actionName(action),
      pendingEdit,
      outcome,
      ...(opts.reason ? { reason: opts.reason } : {}),
    });
  } catch (err) {
    logger.debug('[mark-record] could not record a pending memory edit', { err: String(err) });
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

/** The facts a row holds, each checked, with nothing for one that is missing or does not fit. */
function cardFacts(facts: MarkCardFacts | null | undefined): MarkCardFacts {
  const named = (name: string | undefined) => name !== undefined && APP_NAME_PATTERN.test(name);
  return {
    ...(facts?.teamWriteWhy ? { teamWriteWhy: facts.teamWriteWhy } : {}),
    ...(facts?.startedBy ? { startedBy: facts.startedBy } : {}),
    ...(facts?.unknownForHistory ? { unknownForHistory: true } : {}),
    ...(facts?.startedAs ? { startedAs: facts.startedAs } : {}),
    ...(named(facts?.app) ? { app: facts!.app } : {}),
    ...(named(facts?.operation) ? { operation: facts!.operation } : {}),
  };
}

/**
 * Write the `asked` `turn.mark_card` row for a card a mark raised, or for any connected-app write's
 * card, and keep it so its answer is written later ({@link settleMarkCard}). Never throws.
 *
 * @param turn - The calling session and agent, as the gate knows them.
 * @param action - The action the card asks about, by id.
 * @param approvalId - The card's approval id.
 * @param facts - What else the gate knows of the card.
 * @param marked - Whether a mark raised it. One it did not is written only for a connected-app
 *   write, which is one whose facts say who started its chain.
 */
export function recordMarkCard(
  turn: MarkTurn,
  action: string,
  approvalId: string,
  facts?: MarkCardFacts | null,
  marked = true
): void {
  if (!marked && !facts?.startedBy) return;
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
      ...(marked ? {} : { unmarked: true as const }),
      ...(decline ? { sameSourceDecline: decline } : {}),
      ...cardFacts(facts),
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
 * Write the answer to a recorded card: granted, denied or expired. A card never recorded, or one
 * asked before a restart, writes nothing. Called once per answer, from where every card's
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
