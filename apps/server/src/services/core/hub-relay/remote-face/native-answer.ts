/**
 * A person's answer to a remote run's native ask (spec `space-computer-contract`
 * §5.2 "Answers", §5.7, §6.6; proofs G12, D8 and D19; step W16):
 * `turn.answer { runId, askId, inputDigest, response }`, agent computers only.
 *
 * - **Only against the home's own card** (`NativeCards`, W14): the card for
 *   this computer, the boot its latest status names, the run and the ask.
 *   No card (never one, a DorkOS tool's, another boot's), or one past its
 *   time, is refused here and nothing is sent.
 * - **Kept before it leaves** (`wire_pending_answers`). An answer that cannot
 *   be written is refused, and its card is kept. Then the card is consumed, so
 *   a second answer to the same ask is refused, whatever the first came to.
 * - **Delivered once.** Sent at once when the computer is present; while it is
 *   away, or when the send got no answer (a drop), it is sent when a status
 *   of the same boot still lists the ask (D19, D8). Never two sends of it at
 *   once. The computer's answer deletes it. A status of another boot means the
 *   computer restarted: the ask is gone, the answer is dropped, and the person
 *   is told it was not used. A status of the same boot that no longer lists
 *   the ask drops it.
 * - **One time only.** The frame carries a yes or a no and the reason for a
 *   no: never a standing yes ("always allow"), which is the home's own record,
 *   and never a name, which the home stamps on its own record.
 * - **The person's proof is the caller's** (the answers door, the approval
 *   card's step-up), checked before this is reached; nothing here checks it.
 *
 * Only approvals are carded, so a question or a form of a remote turn is refused.
 *
 * @module services/core/hub-relay/remote-face/native-answer
 */
import type { TurnAnswer } from '@dorkos/shared/turn-answer';
import {
  encodeTurnControlFrame,
  parseTurnControlAnswer,
  type TurnAnswerRequest,
  type WireTurnAnswer,
} from '@dorkos/shared/wire/turns';
import type { ComputerReportRuns } from '../computer-status/computer-reports.js';
import type { NativeCards } from '../native-cards/native-cards.js';
import type { RulesChannel } from '../rules-copy/home-rules.js';

/** The longest reason for a no the frame carries: a person's words to the agent, nothing more. */
const DENY_REASON_MAX = 2_000;

/** Which answer: the computer record, the boot its status named, the run and the ask. */
interface AnswerKey {
  readonly hostId: string;
  readonly bootId: string;
  readonly runId: string;
  readonly askId: string;
}

/** One answer kept until the computer answers it. */
export interface KeptAnswer extends AnswerKey {
  readonly inputDigest: string;
  readonly response: WireTurnAnswer;
  readonly givenAt: number;
}

/** The home's kept answers (`wire_pending_answers`). */
export interface KeptAnswers {
  /** Keep one before it is sent; throws when it cannot be written. */
  keep(answer: KeptAnswer): void;
  /** Every answer kept for one computer, oldest first. */
  of(hostId: string): KeptAnswer[];
  /** It is owed no more. */
  forget(key: AnswerKey): void;
}

/** What one computer's answers read. */
export interface NativeAnswerDeps {
  /** The computer record's ULID, as the cards are keyed, or `null` when the home has none. */
  hostId(): string | null;
  /** The computer's live connection, or `null` while it is away. */
  channel(): RulesChannel | null;
  /** The computer's latest applied status, or `null` before one. */
  latest(): ComputerReportRuns | null;
  /** The home's native cards, or `null` where none are kept. */
  cards(): Pick<NativeCards, 'card' | 'consume'> | null;
  /** The home's kept answers, or `null` where none are kept: then nothing is answered. */
  kept(): KeptAnswers | null;
  /** Told of an answer the computer's restart left unused, so the person hears of it. */
  unused?(answer: KeptAnswer): void;
  /** The home's clock, epoch ms; `Date.now` by default. */
  now?(): number;
}

/** One kept answer's key, as text. */
const keyOf = (key: AnswerKey) => `${key.hostId} ${key.bootId} ${key.runId} ${key.askId}`;

/** One computer's answers to its native asks. */
export class NativeAnswers {
  /** Answers on their way to the computer now, so none goes twice at once. */
  private readonly inFlight = new Set<string>();

  /**
   * Answer one computer's native asks.
   *
   * @param deps - Its channel, status, the home's cards and the kept answers.
   */
  constructor(private readonly deps: NativeAnswerDeps) {}

  /**
   * A person's answer to one native ask of a run, once, bound to its card.
   *
   * @param runId - The run.
   * @param askId - The ask, as the computer's status lists it.
   * @param response - The person's answer.
   * @returns True when the answer was taken: applied, or kept to be sent when
   *   the computer is back. False when nothing was taken, or the computer
   *   answered that it was not applied.
   */
  async answer(runId: string, askId: string, response: TurnAnswer): Promise<boolean> {
    if (response.kind !== 'tool') return false;
    const cards = this.deps.cards();
    const kept = this.deps.kept();
    const bootId = this.deps.latest()?.bootId ?? null;
    const hostId = this.deps.hostId();
    if (cards === null || kept === null || bootId === null || hostId === null) return false;
    const key = { hostId, bootId, runId, askId };
    const card = cards.card(key);
    if (!card || card.expired) return false;
    const answer: KeptAnswer = {
      ...key,
      inputDigest: card.digest,
      response: {
        kind: 'tool',
        approved: response.approved,
        ...(!response.approved && response.denyReason
          ? { denyReason: response.denyReason.slice(0, DENY_REASON_MAX) }
          : {}),
      },
      givenAt: (this.deps.now ?? Date.now)(),
    };
    if (encodeTurnControlFrame('c0', requestOf(answer)) === null) return false;
    // Fail closed: an answer that cannot be kept is refused, and its card stays.
    try {
      kept.keep(answer);
    } catch {
      return false;
    }
    // Spent before it leaves: a second answer to this ask is refused, whatever this one comes to.
    if (!cards.consume(key, card.digest)) {
      kept.forget(key);
      return false;
    }
    const channel = this.deps.channel();
    // Away: kept, and sent when a status of this boot still lists the ask (D19).
    if (channel === null) return true;
    return this.deliver(channel, answer);
  }

  /**
   * A status was applied: send each kept answer whose ask it still lists, drop
   * those whose ask is gone, and tell the person of those a restart left unused.
   */
  async statusApplied(): Promise<void> {
    const kept = this.deps.kept();
    const hostId = this.deps.hostId();
    const latest = this.deps.latest();
    if (kept === null || hostId === null || latest === null) return;
    const channel = this.deps.channel();
    const listed = new Set(latest.asks.map((ask) => `${ask.runId} ${ask.askId}`));
    for (const answer of kept.of(hostId)) {
      if (answer.bootId !== latest.bootId) {
        kept.forget(answer);
        this.deps.unused?.(answer);
        continue;
      }
      if (!listed.has(`${answer.runId} ${answer.askId}`)) {
        if (!this.inFlight.has(keyOf(answer))) kept.forget(answer);
        continue;
      }
      if (channel !== null) await this.deliver(channel, answer);
    }
  }

  /** Send one kept answer, unless it is on its way already; the computer's answer ends it. */
  private async deliver(channel: RulesChannel, answer: KeptAnswer): Promise<boolean> {
    const key = keyOf(answer);
    if (this.inFlight.has(key)) return true;
    this.inFlight.add(key);
    try {
      const request = requestOf(answer);
      const sent = await channel.sendControl(
        ['turn.answer'],
        (id) => encodeTurnControlFrame(id, request),
        parseTurnControlAnswer(request)
      );
      if (!sent.ok) {
        // Not agreed: it can never be sent, so it is not taken.
        if (sent.error.code === 'needs_update') {
          this.deps.kept()?.forget(answer);
          return false;
        }
        // No answer: it stays kept, and goes again with the computer's next status (D8).
        return true;
      }
      this.deps.kept()?.forget(answer);
      return (sent.body as { ok: boolean }).ok;
    } finally {
      this.inFlight.delete(key);
    }
  }
}

/** The frame's request for a kept answer. */
function requestOf(answer: KeptAnswer): TurnAnswerRequest {
  return {
    op: 'turn.answer',
    runId: answer.runId,
    askId: answer.askId,
    inputDigest: answer.inputDigest,
    response: answer.response,
  };
}
