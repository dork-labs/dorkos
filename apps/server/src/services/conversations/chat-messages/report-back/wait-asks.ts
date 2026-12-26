/**
 * Which of a spin-off's waits on the person have reported (DOR-5728). One wait is one open card,
 * keyed by the card's own id, and it reports once. It counts as reported only once its report
 * reached the parent or sits in the outbox to go: a try that settled without reaching it (every
 * delivery failed, or the ask was answered before it went) leaves the wait open, so the next
 * look at the same card reports it. When a wait reports is `wait-reports.ts`.
 *
 * @module services/conversations/chat-messages/report-back/wait-asks
 */
import { randomUUID } from 'node:crypto';
import { logError, logger } from '../../../../lib/logger.js';
import type {
  ReportOutboxRow,
  SavedReport,
} from '../../../rooms/handoff/outbox/report-outbox-store.js';
import type { ChatReportBack, ChatReportBackDeps } from '../chat-report-back.js';
import type { Wait } from './wait-reports.js';

type Journal = NonNullable<ChatReportBackDeps['outbox']>['reports'];

/** The most tries one wait gets before it stops asking, saved or live. */
const MAX_TRIES = 3;

/** The most reported waits remembered in memory; the outbox keeps the rest. */
const MAX_REMEMBERED = 5_000;

/** What a wait's report is about, when no open ask says it. */
const NOTHING_SAID = 'It is waiting for the person to approve something.';

/**
 * Report a chat's wait on the person: every open card, oldest first, each under its own id, so the
 * agent asking again on a card is the same wait. Call it whenever the chat may have started
 * waiting: its lifecycle moved to `blocked`, or a card opened while it already was.
 *
 * @param reportBack - Report-back.
 * @param openAskIds - A chat's open asks' ids, oldest first, when known.
 * @param what - What a chat's open ask is about, by its id, in plain words, when known.
 * @returns The reporter: it resolves to whether a report went, and never throws.
 */
export function waitReporter(
  reportBack: Pick<ChatReportBack, 'onWaiting'>,
  openAskIds: (sessionId: string) => readonly string[] | undefined,
  what: (sessionId: string, cardId: string) => string | undefined
): (sessionId: string) => Promise<boolean> {
  const epoch = randomUUID();
  let unnamed = 0;
  return async (sessionId) => {
    const cards = openAskIds(sessionId) ?? [];
    const waits: Wait[] = cards.map((card) => ({
      key: `${sessionId}:ask:${card}`,
      what: what(sessionId, card) ?? NOTHING_SAID,
      card,
    }));
    // A wait whose card has no id here.
    if (waits.length === 0)
      waits.push({ key: `${sessionId}:${epoch}:${(unnamed += 1)}`, what: NOTHING_SAID });
    const went = await Promise.all(
      waits.map((wait) =>
        reportBack.onWaiting(sessionId, wait).catch((err: unknown) => {
          logger.warn('[chat report-back] a wait could not be reported', {
            sessionId,
            ...logError(err),
          });
          return false;
        })
      )
    );
    return went.includes(true);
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

/**
 * Whether an earlier turn or boot saved this try and nothing was sent yet, so a newer one may take
 * it over: it waits for its look (`wait-reports.ts`), or the boot that held it is gone.
 */
function unsent(journal: Journal, row: ReportOutboxRow): boolean {
  if (row.state !== 'collecting' && row.state !== 'deferred') return false;
  if (!journal.holds(row.id)) return true;
  if (row.state === 'collecting') return false;
  try {
    return journal.decode(row).wait?.dueAt !== undefined;
  } catch {
    return false;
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
   * Let a wait go with no try made to send it, so it stays open and costs no try.
   *
   * @param key - The wait.
   */
  release(key: string): void {
    this.open.delete(key);
  }

  /**
   * Save the wait's next try. An earlier try that went ends it; one that settled without
   * reaching the parent leaves its row, and the next try takes the next key. One an earlier turn
   * or boot left unsent is taken over, and costs no try.
   *
   * @param key - The wait.
   * @param journal - The report outbox, when there is one.
   * @param now - Epoch ms.
   * @param create - Saves a try under its row key, with the one it takes over, if any.
   * @returns A fresh row, `'went'` when an earlier try went, or undefined with no saved row.
   */
  save(
    key: string,
    journal: Journal | undefined,
    now: number,
    create: (rowKey: string, taken?: SavedReport) => ReportOutboxRow | undefined
  ): ReportOutboxRow | 'went' | undefined {
    let tries = 0;
    let taken: SavedReport | undefined;
    for (let n = 0; tries < MAX_TRIES; n += 1) {
      const row = create(n === 0 ? `ask:${key}` : `ask:${key}:${n}`, taken);
      if (!row || !journal) return row;
      if (unsent(journal, row)) {
        taken = journal.decode(row);
        journal.dropWait(row.id, now);
      } else if (row.state === 'collecting') return row;
      else if (wentToParent(journal, row)) return 'went';
      else if (row.state !== 'superseded') tries += 1;
    }
    return 'went';
  }
}
