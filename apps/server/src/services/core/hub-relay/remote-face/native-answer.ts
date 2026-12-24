/**
 * A person's answer to a remote run's native ask (spec `space-computer-contract`
 * §5.2 "Answers", §5.7, proof G12; step W16): `turn.answer { runId, askId,
 * inputDigest, response }`, agent computers only.
 *
 * - **Only against the home's own card** (`NativeCards`, W14): the card for
 *   this computer, the boot its latest status names, the run and the ask.
 *   No card (never one, a DorkOS tool's, another boot's), or one past its
 *   time, is refused here and nothing is sent.
 * - **Once.** The card is consumed, with the digest it showed, before the
 *   frame leaves, so a second answer to the same ask is refused, whatever the
 *   first came to.
 * - **One time only.** The frame carries a yes or a no and the reason for a
 *   no: never a standing yes ("always allow"), which is the home's own record,
 *   and never a name, which the home stamps on its own record.
 * - **The person's proof is the caller's** (the answers door, with its
 *   passkey rule), checked before this is reached; nothing here checks it.
 *
 * Not wired (W16's "Needs a ruling"): an answer while the computer is away
 * is refused with the card kept, and an answer lost to a drop is spent, until
 * `wire_pending_answers` holds them; only approvals are carded, so a question
 * or a form of a remote turn is refused.
 *
 * @module services/core/hub-relay/remote-face/native-answer
 */
import type { TurnAnswer } from '@dorkos/shared/turn-answer';
import {
  encodeTurnControlFrame,
  parseTurnControlAnswer,
  type TurnAnswerRequest,
} from '@dorkos/shared/wire/turns';
import type { NativeCards } from '../native-cards/native-cards.js';
import type { RulesChannel } from '../rules-copy/home-rules.js';

/** The longest reason for a no the frame carries: a person's words to the agent, nothing more. */
const DENY_REASON_MAX = 2_000;

/** What one answer reads. */
export interface NativeAnswerDeps {
  /** The computer record's ULID, as the cards are keyed, or `null` when the home has none. */
  hostId(): string | null;
  /** The computer's live connection, or `null` while it is away. */
  channel(): RulesChannel | null;
  /** The boot the computer's latest applied status names, or `null` before one. */
  bootId(): string | null;
  /** The home's native cards, or `null` where none are kept. */
  cards(): Pick<NativeCards, 'card' | 'consume'> | null;
}

/**
 * Send a person's answer to one native ask of a run, once, bound to its card.
 *
 * @param deps - The computer's channel, its boot and the home's cards.
 * @param runId - The run.
 * @param askId - The ask, as the computer's status lists it.
 * @param response - The person's answer.
 * @returns Whether the computer applied it; false when nothing was sent, or no answer came.
 */
export async function sendNativeAnswer(
  deps: NativeAnswerDeps,
  runId: string,
  askId: string,
  response: TurnAnswer
): Promise<boolean> {
  if (response.kind !== 'tool') return false;
  const cards = deps.cards();
  const bootId = deps.bootId();
  const channel = deps.channel();
  const hostId = deps.hostId();
  if (cards === null || bootId === null || channel === null || hostId === null) return false;
  const key = { hostId, bootId, runId, askId };
  const card = cards.card(key);
  if (!card || card.expired) return false;
  const request: TurnAnswerRequest = {
    op: 'turn.answer',
    runId,
    askId,
    inputDigest: card.digest,
    response: {
      kind: 'tool',
      approved: response.approved,
      ...(!response.approved && response.denyReason
        ? { denyReason: response.denyReason.slice(0, DENY_REASON_MAX) }
        : {}),
    },
  };
  const encode = (id: string) => encodeTurnControlFrame(id, request);
  if (encode('c0') === null) return false;
  // Spent before it leaves: a second answer to this ask is refused, whatever this one comes to.
  if (!cards.consume(key, card.digest)) return false;
  const answer = await channel.sendControl(
    ['turn.answer'],
    encode,
    parseTurnControlAnswer(request)
  );
  return answer.ok && (answer.body as { ok: boolean }).ok;
}
