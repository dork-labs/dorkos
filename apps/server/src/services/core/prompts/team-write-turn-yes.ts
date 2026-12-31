/**
 * A person's one yes for a turn whose chain the server can't place: the card it answers covers
 * every issue and comment write on that connection for the rest of that turn.
 *
 * The yes is kept against the turn's stretch (`turn-power/chain-origin/turn-moment.ts`), so it lapses when the
 * turn ends and when any message is delivered into it. A message that arrives while the card waits
 * counts too: the yes then covers only the one write it was given for. Memory only, so a restart
 * ends it.
 *
 * It also keeps which calls a runtime's own gate handed on to DorkOS's card. Only DorkOS's card can
 * say it covers the turn, so the runtime shows none, and DorkOS's gate must then ask.
 *
 * @module services/core/prompts/team-write-turn-yes
 */
import { WHOLE_TURN_YES_NOTE } from '@dorkos/shared/approval-schemas';
import { turnKeyOf, turnMomentOf } from './turn-facts.js';

/** How many entries each record keeps, oldest dropped first: a dropped one asks again. */
const MEMORY = 10_000;

/** The turn and connection a card's yes covers, when it covers more than its own write. */
export interface CoveredTurn {
  /** The chat whose turn it is. */
  readonly chat: string;
  /** The connection it writes to. */
  readonly connectionId: string;
}

/**
 * A card's sentence, with {@link WHOLE_TURN_YES_NOTE} when its yes covers the rest of the turn.
 *
 * @param summary - The card's own sentence.
 * @param covers - What the yes covers, if more than this write.
 */
export function withWholeTurnNote(summary: string, covers: CoveredTurn | undefined): string {
  return covers ? `${summary} ${WHOLE_TURN_YES_NOTE}` : summary;
}

/** `<stretch>|<connection>` a person said yes to. */
const yeses = new Set<string>();

/** Card's approval id → the `<stretch>|<connection>` it was raised in, and what its yes covers. */
const askedCards = new Map<string, { readonly key: string; readonly covers: CoveredTurn }>();

/** Turn → the binding digests a runtime's gate handed on, and how many of each have not run yet. */
const handedOn = new Map<string, Map<string, number>>();

function keyOf(chat: string | undefined, connectionId: string): string | undefined {
  const moment = chat === undefined ? undefined : turnMomentOf(chat);
  return moment === undefined ? undefined : `${moment}|${connectionId}`;
}

/**
 * Whether a person's yes covers this connection in the chat's turn right now.
 *
 * @param chat - The chat the call runs in.
 * @param connectionId - The connection it writes to.
 */
export function turnYesStands(chat: string | undefined, connectionId: string): boolean {
  const key = keyOf(chat, connectionId);
  return key !== undefined && yeses.has(key);
}

/**
 * Note a card whose yes will cover the rest of its turn, as it is raised. One that covers only its
 * own write is not kept.
 *
 * @param approvalId - The card's approval id.
 * @param covers - What the yes covers, if more than this write.
 */
export function noteWholeTurnCard(approvalId: string, covers: CoveredTurn | undefined): void {
  const key = covers && keyOf(covers.chat, covers.connectionId);
  if (!covers || key === undefined) return;
  askedCards.set(approvalId, { key, covers });
  if (askedCards.size > MEMORY) askedCards.delete(askedCards.keys().next().value!);
}

/**
 * Whether a yes to a waiting card would cover the rest of its turn right now, for the card's words
 * (`coversTurn`). Never ask it to decide a call: {@link turnYesStands} does that.
 *
 * @param approvalId - The card's approval id.
 */
export function cardCoversTurn(approvalId: string): boolean {
  const asked = askedCards.get(approvalId);
  return asked !== undefined && asked.key === keyOf(asked.covers.chat, asked.covers.connectionId);
}

/**
 * Take the yes of a card that covers its turn, as the approved call runs. It stands only when the
 * turn is still in the stretch the card was raised in; a card that covers one write changes nothing.
 *
 * @param approvalId - The approval the call ran on.
 * @param chat - The chat the call runs in.
 * @param connectionId - The connection it writes to.
 */
export function takeWholeTurnYes(
  approvalId: string,
  chat: string | undefined,
  connectionId: string
): void {
  const asked = askedCards.get(approvalId)?.key;
  askedCards.delete(approvalId);
  if (asked === undefined || asked !== keyOf(chat, connectionId)) return;
  yeses.add(asked);
  if (yeses.size > MEMORY) yeses.delete(yeses.values().next().value!);
}

/**
 * Note that a runtime's own gate showed no card for a call, because DorkOS's gate decides it.
 *
 * @param digest - The call's binding digest.
 * @param chat - The chat the call runs in.
 */
export function noteHandedOn(digest: string, chat: string | undefined): void {
  const turn = chat === undefined ? undefined : turnKeyOf(chat);
  if (turn === undefined) return;
  const waiting = handedOn.get(turn) ?? new Map<string, number>();
  handedOn.set(turn, waiting.set(digest, (waiting.get(digest) ?? 0) + 1));
  if (handedOn.size > MEMORY) handedOn.delete(handedOn.keys().next().value!);
}

/**
 * Whether a runtime's own gate handed on a call of this turn that has not run yet. Any one counts,
 * not only this call's own binding, so a call whose binding changed on the way still asks.
 *
 * @param chat - The chat the call runs in.
 */
export function wasHandedOn(chat: string | undefined): boolean {
  const turn = chat === undefined ? undefined : turnKeyOf(chat);
  return turn !== undefined && (handedOn.get(turn)?.size ?? 0) > 0;
}

/**
 * Drop a handed-on call as it runs: DorkOS's gate has decided it. Only its own note goes. A call
 * whose binding changed on the way leaves its note, so the turn's later ones ask: dropping another
 * call's note instead would let that one run unasked.
 *
 * @param digest - The call's binding digest.
 * @param chat - The chat the call runs in.
 */
export function settleHandedOn(digest: string, chat: string | undefined): void {
  const turn = chat === undefined ? undefined : turnKeyOf(chat);
  const waiting = turn === undefined ? undefined : handedOn.get(turn);
  const count = waiting?.get(digest);
  if (turn === undefined || !waiting || count === undefined) return;
  if (count > 1) waiting.set(digest, count - 1);
  else waiting.delete(digest);
  if (waiting.size === 0) handedOn.delete(turn);
}

/**
 * Forget every yes, card and hand-over, as a restart does. For tests.
 *
 * @internal Exported for testing.
 */
export function resetTurnYeses(): void {
  yeses.clear();
  askedCards.clear();
  handedOn.clear();
}
