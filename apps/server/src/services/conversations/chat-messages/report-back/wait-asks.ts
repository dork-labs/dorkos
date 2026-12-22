/**
 * Which of a spin-off's waits on the person have reported (DOR-5728). One wait is one open card,
 * keyed by the card's own id, and it reports once. It counts as reported only once its report
 * reached the parent or sits in the outbox to go: a try that settled without reaching it (every
 * delivery failed, or the ask was answered before it went) leaves the wait open, so the next
 * look at the same card reports it. Split from `chat-report-back.ts`, which sends the report.
 *
 * @module services/conversations/chat-messages/report-back/wait-asks
 */
import { randomUUID } from 'node:crypto';
import { logError, logger } from '../../../../lib/logger.js';
import type { ReportOutboxRow } from '../../../rooms/handoff/outbox/report-outbox-store.js';
import type { ChatReportBack, ChatReportBackDeps } from '../chat-report-back.js';

type Journal = NonNullable<ChatReportBackDeps['outbox']>['reports'];

/** The most tries one wait gets before it stops asking, saved or live. */
const MAX_TRIES = 3;

/** The most reported waits remembered in memory; the outbox keeps the rest. */
const MAX_REMEMBERED = 5_000;

/**
 * The key a chat's wait reports under: the newest open card's own id that has not reported, so
 * the agent asking again on a card, or another blocked announce while it stays open, is the same
 * wait, and a card that opens beside one already reported is a new one.
 *
 * @param sessionId - The chat.
 * @param openAskIds - Its open asks' ids, oldest first, when known.
 * @param reported - Whether a key has reported.
 * @param unnamed - A fresh key, for a wait whose card has no id here.
 */
function waitKeyOf(
  sessionId: string,
  openAskIds: readonly string[] | undefined,
  reported: (key: string) => boolean,
  unnamed: () => string
): string {
  const keys = (openAskIds ?? []).map((card) => `${sessionId}:ask:${card}`).reverse();
  return keys.find((key) => !reported(key)) ?? keys[0] ?? unnamed();
}

/** What a wait's report is about, when no open ask says it. */
const NOTHING_SAID = 'It is waiting for the person to approve something.';

/**
 * Report a chat's wait on the person, keyed by {@link waitKeyOf}. Call it whenever the chat may
 * have started waiting: its lifecycle moved to `blocked`, or a card opened while it already was.
 *
 * @param reportBack - Report-back.
 * @param openAskIds - A chat's open asks' ids, oldest first, when known.
 * @param what - What a chat's open ask is about, in plain words, when known.
 * @returns The reporter: it resolves to whether a report went, and never throws.
 */
export function waitReporter(
  reportBack: Pick<ChatReportBack, 'onWaiting' | 'hasReported'>,
  openAskIds: (sessionId: string) => readonly string[] | undefined,
  what: (sessionId: string) => string | undefined
): (sessionId: string) => Promise<boolean> {
  const epoch = randomUUID();
  let unnamed = 0;
  return (sessionId) => {
    const key = waitKeyOf(
      sessionId,
      openAskIds(sessionId),
      (seen) => reportBack.hasReported(seen),
      () => `${sessionId}:${epoch}:${(unnamed += 1)}`
    );
    return reportBack
      .onWaiting(sessionId, { key, what: what(sessionId) ?? NOTHING_SAID })
      .catch((err: unknown) => {
        logger.warn('[chat report-back] a wait could not be reported', {
          sessionId,
          ...logError(err),
        });
        return false;
      });
  };
}

/**
 * Whether a saved report reached its parent, or is queued to. A chat send that threw ended
 * `interrupted` with nothing delivered, so it does not count: that row is never replayed, and the
 * next look at the same card, a new try, is how the parent hears. A delivery a restart cut off, or
 * a room seat's turn that began, may have arrived, so it counts.
 *
 * @param journal - The report outbox.
 * @param row - The saved report, or undefined.
 */
export function wentToParent(journal: Journal, row: ReportOutboxRow | undefined): boolean {
  if (!row) return false;
  if (['deferred', 'ready', 'dispatching', 'running'].includes(row.state)) return true;
  if (row.state !== 'delivered' && row.state !== 'interrupted') return false;
  try {
    const saved = journal.decode(row);
    // A wait answered before its report went is finished with no message.
    if (row.state === 'delivered') return saved.message !== undefined;
    return journal.mayHaveArrived(row) || saved.seat !== null;
  } catch {
    return row.state === 'interrupted';
  }
}

/** The waits that reported, and the ones on their way. */
export class WaitAsks {
  private readonly reported = new Set<string>();
  private readonly open = new Set<string>();
  /** Tries that did not go, by wait: the cap for a chat with no outbox, or one that failed to save. */
  private readonly failed = new Map<string, number>();

  /**
   * Whether a wait has reported or is reporting now, as far as this process knows, so a card
   * opening meanwhile takes its own key.
   *
   * @param key - The wait.
   */
  has(key: string): boolean {
    return this.reported.has(key) || this.open.has(key);
  }

  /**
   * Take a wait to report.
   *
   * @param key - The wait.
   * @returns False when it reported already or another look is reporting it now.
   */
  begin(key: string): boolean {
    if (this.reported.has(key) || this.open.has(key)) return false;
    this.open.add(key);
    return true;
  }

  /**
   * Let a wait go, remembering it when its report went, or once it has failed
   * {@link MAX_TRIES} times, so a card the parent cannot take stops asking.
   *
   * @param key - The wait.
   * @param went - Whether its report reached the parent or is queued to.
   */
  end(key: string, went: boolean): void {
    this.open.delete(key);
    const failed = went ? 0 : (this.failed.get(key) ?? 0) + 1;
    if (failed > 0 && failed < MAX_TRIES) {
      this.failed.set(key, failed);
      return;
    }
    this.failed.delete(key);
    this.reported.add(key);
    if (this.reported.size > MAX_REMEMBERED) {
      const oldest = this.reported.values().next().value;
      if (oldest !== undefined) this.reported.delete(oldest);
    }
  }

  /**
   * Save the wait's next try. An earlier try that went ends it; one that settled without
   * reaching the parent leaves its row, and the next try takes the next key.
   *
   * @param key - The wait.
   * @param journal - The report outbox, when there is one.
   * @param create - Saves a try under its row key.
   * @returns A fresh row, `'went'` when an earlier try went, or undefined with no saved row.
   */
  save(
    key: string,
    journal: Journal | undefined,
    create: (rowKey: string) => ReportOutboxRow | undefined
  ): ReportOutboxRow | 'went' | undefined {
    for (let attempt = 0; attempt < MAX_TRIES; attempt += 1) {
      const row = create(attempt === 0 ? `ask:${key}` : `ask:${key}:${attempt}`);
      if (!row || row.state === 'collecting') return row;
      if (!journal || wentToParent(journal, row)) return 'went';
    }
    return 'went';
  }
}
