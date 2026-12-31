/**
 * What an approval card says, and what it notes once it has an id: what the call would do
 * (`gated-attempt-sentence.ts`), what a yes covers past that one call, and, for a package card, that
 * the request followed words from outside the team.
 *
 * @module services/core/capabilities/approval-card/card-sentence
 */
import type { ApprovalServiceAction, ApprovalSubject } from '@dorkos/shared/approval-schemas';
import { withOutsideWordsNote } from '../../approvals/index.js';
import {
  noteWholeTurnCard,
  withWholeTurnNote,
  type CoveredTurn,
} from '../../prompts/team-write-turn-yes.js';
import { cardNotesOutsideWords } from '../marked-turn-holds.js';
import type { GatedAction } from '../tier-enforcement.js';
import { describeGatedAttempt, type Asker } from './gated-attempt-sentence.js';

/**
 * The sentence one card is raised with. A card whose yes covers the rest of the turn also carries
 * `onNewId`, which notes it under its new id; any other card's request stays as it is.
 *
 * @param action - The capability or tool being requested.
 * @param input - The parsed input the approval is bound to.
 * @param who - Who asked, when anything names them.
 * @param subject - The named target, when the caller could resolve one.
 * @param serviceAction - The connected-app action in words, when this is one.
 * @param turn - The chat that asked, as the gate verified it, and whether its turn read words from
 *   outside the team.
 * @param card - What the permission says of the card, if any.
 */
export function cardSentence(
  action: GatedAction,
  input: unknown,
  who: Asker | undefined,
  subject: ApprovalSubject | undefined,
  serviceAction: ApprovalServiceAction | undefined,
  turn: { readonly sessionId: string | undefined; readonly readOutsideWords: () => boolean },
  card: { readonly coversTurn?: CoveredTurn } | null | undefined
): { summary: string; onNewId?: (approvalId: string) => void } {
  const coversTurn = card?.coversTurn;
  const summary = withOutsideWordsNote(
    withWholeTurnNote(
      describeGatedAttempt(action, input, who, subject, serviceAction, turn.sessionId),
      coversTurn
    ),
    cardNotesOutsideWords(action.id) && turn.readOutsideWords()
  );
  if (coversTurn === undefined) return { summary };
  return { summary, onNewId: (id) => noteWholeTurnCard(id, coversTurn) };
}
