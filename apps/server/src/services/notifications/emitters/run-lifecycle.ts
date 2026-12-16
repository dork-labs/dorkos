/**
 * Turns run endings into notifications (spec `computer-side-starts-alone`
 * §5.5, step C13). Space side: it hears the run record through the space face
 * of the turn port (`turnPort().watch`) and a chat's re-key through
 * `onChatRekeyed`, and never imports turn code.
 *
 * - **A run failed** (`failed`, or `refused` at settle). Nothing is WRITTEN
 *   here: while it stands, the chat's own lifecycle is the truth and the
 *   attention surfaces derive it. What does happen is that the escalation
 *   clock starts, because `session.error` is a Blocking condition and a
 *   machine nobody is sitting at is exactly when one matters (DOR-1387).
 * - **A run hit a usage limit** (`limited`). Told once per account episode as
 *   `account.limited`, never as `session.error`, and never escalated: it ends
 *   on its own at the reset.
 * - **An error cleared.** The chat's next run started while an episode stood.
 *   A standing condition ending, so this is where its one history row is
 *   written; the disarm rides `resolveStanding`.
 *
 * A finished turn is not told here: its run owes a `notify_person` effect,
 * claimed at `turn_end` by the run record itself (`runs/effects/turn-notices.ts`).
 * A turn with no run tells nobody (C13 design §4, "Runless turns").
 *
 * Every word is the space side's own: the chat's name from where it runs,
 * the agent and runtime from the run row, an account's name from the usage
 * store (security M4). Endings `stopped`, `shutdown` and `process_died` tell
 * nothing, as they did before.
 *
 * ## An error EPISODE, not an errored chat
 *
 * A chat can fall over, be fixed, and fall over again. Those are two separate
 * things to be told about, so the episode map stamps when the current episode
 * began and {@link sessionErrorPayload} carries that timestamp into the
 * kind's dedupe key. Both edges of one episode go through that one builder,
 * which is what makes the resolution's key identical to the arm's, and an
 * identical key is the whole disarm (DOR-1387 review).
 *
 * @module services/notifications/emitters/run-lifecycle
 */
import { isBeatTurn } from '../../heartbeats/beat-turns.js';
import { wakeAgent } from '../../heartbeats/event-wakes.js';
import { hasMarks, type TurnMarks } from '../../core/turn-power/turn-marks.js';
import { createHash } from 'node:crypto';
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import { logger } from '../../../lib/logger.js';
import { onChatRekeyed } from '../../conversations/chat-origin/chat-rekey.js';
import { notify, resolveStanding } from '../notification-service.js';
import { sessionLabelFor } from '../notification-copy.js';
import type { TurnRun } from '../../runs/index.js';
import { armEscalation, cancelEscalationByKey } from '../escalation-service.js';
import { notificationEntry, type NotificationPayload } from '../notification-registry.js';
import { getAccountUsageStore } from '../../core/usage/current-usage-store.js';
import { canonicalAccountPath } from '../../core/usage/runtime-accounts.js';
import { LEDGER_RUNTIMES, type LedgerRuntime } from '@dorkos/shared/account-usage';

/**
 * The limit a chat's run stopped on, as the space side's limit store keeps it.
 *
 * @internal Exported for testing.
 */
export interface StoredLimit {
  /** The account's registry id, or `null` for an unregistered folder. */
  accountId: string | null;
  /** The ledger window that rejected work. */
  window: string;
  /** When it resets, ISO 8601, or `null` when unknown. */
  resetsAt: string | null;
  /** When the limit was hit, ISO 8601. */
  since: string;
  /** The account folder the chat ran in, for an unregistered account's label and identity. */
  accountPath: string | null;
}

/** What the emitter reads of the rest of the server, handed in at startup. */
export interface RunLifecycleReads {
  /** The folder a chat runs in, for its name in a sentence. */
  cwdOf: (chatId: string) => string | undefined;
  /** The usage limit a chat's run stopped on, when one is stored (C13 design Q4). */
  limitOf: (chatId: string) => StoredLimit | null;
  /** The chat's latest run, for the agent and runtime of a notice that names no run. */
  lastRunOf: (chatId: string) => TurnRun | undefined;
  /**
   * The marks a run's turn ended with: its own frozen copy (C11-3,
   * `runs/turn-levels`), never the chat's marks now. `undefined` when the run
   * froze none; may throw. Either way nobody is woken.
   */
  frozenMarksOf: (runId: string) => TurnMarks | undefined;
}

let reads: RunLifecycleReads | undefined;

/**
 * Describe one error episode, for both edges of it.
 *
 * The ONE builder both the arm and the resolution go through, because the
 * escalation is disarmed by key: `notificationEntry('session.error')
 * .dedupeKey(payload)` has to produce the same string at the start and the end
 * of an episode. The label is read again rather than remembered: it is not
 * part of the key.
 *
 * @param chatId - The chat whose run failed.
 * @param since - When THIS episode started, stamped once at the failure.
 * @param agentId - The run's agent, when it has one.
 */
function sessionErrorPayload(
  chatId: string,
  since: string,
  agentId: string | null | undefined
): NotificationPayload<'session.error'> {
  return {
    sessionId: chatId,
    sessionLabel: sessionLabelFor(reads?.cwdOf(chatId)),
    since,
    ...(agentId ? { agentId } : {}),
  };
}

/**
 * A short, stable stand-in for an account folder: the first 12 hex digits of
 * the SHA-256 of its canonical path.
 *
 * @param accountPath - The folder the chat ran in.
 */
function accountRefOf(accountPath: string): string {
  const canonical = canonicalAccountPath(accountPath, undefined);
  return createHash('sha256').update(canonical).digest('hex').slice(0, 12);
}

/** What to call an account with no label, per runtime; never a raw id. */
const UNLABELLED_ACCOUNT: Readonly<Record<LedgerRuntime, string>> = {
  'claude-code': 'Your Claude account',
  codex: 'Your Codex account',
  opencode: 'Your OpenCode account',
  doe: 'Your DorkOS account',
};

/**
 * The runtime a run ran on, for the usage ledgers: the run row's, else Claude
 * Code (the only runtime with more than one account, and the one every limit
 * came from before §6 R).
 *
 * @param run - The run, when one is known.
 */
function ledgerRuntimeOf(run: TurnRun | undefined): LedgerRuntime {
  const runtime = run?.runtime;
  return runtime && (LEDGER_RUNTIMES as readonly string[]).includes(runtime)
    ? (runtime as LedgerRuntime)
    : 'claude-code';
}

/** An account's name as the operator gave it, from the usage store, in the run's runtime. */
function accountLabelOf(
  runtime: LedgerRuntime,
  accountId: string | null,
  accountPath: string | null | undefined
): string {
  const usageStore = getAccountUsageStore();
  const usage = accountId
    ? usageStore?.peek(runtime, [accountId])[0]
    : accountPath
      ? (usageStore?.usageAtPath(runtime, accountPath) ?? undefined)
      : undefined;
  // A raw id (`default`, `default-2`) is never shown: without a label, say what it is.
  return usage?.label ?? UNLABELLED_ACCOUNT[runtime];
}

/**
 * Describe a usage limit a chat's run hit, naming the account the way the
 * operator does. An unregistered folder (`accountId` null) is found by the
 * folder the stored limit recorded, which is also its identity in the dedupe
 * key, as a short hash ({@link accountRefOf}), so the path itself is never
 * stored in the notification. The agent and runtime are the run row's (M4).
 *
 * @param chatId - The chat that stopped.
 * @param run - Its run, for the agent and runtime.
 * @param limit - The limit it stopped on.
 */
function accountLimitedPayload(
  chatId: string,
  run: TurnRun | undefined,
  limit: StoredLimit
): NotificationPayload<'account.limited'> {
  const runtime = ledgerRuntimeOf(run);
  return {
    sessionId: chatId,
    sessionLabel: sessionLabelFor(reads?.cwdOf(chatId)),
    accountId: limit.accountId,
    accountLabel: accountLabelOf(runtime, limit.accountId, limit.accountPath),
    ...(runtime !== 'claude-code' ? { runtime } : {}),
    window: limit.window,
    resetsAt: limit.resetsAt,
    since: limit.since,
    ...(!limit.accountId && limit.accountPath
      ? { accountRef: accountRefOf(limit.accountPath) }
      : {}),
    ...(run?.agentId ? { agentId: run.agentId } : {}),
  };
}

/**
 * Raise an account notice a computer reported (`account.limited` with
 * `autoMoveFailed`, or `account.reset`): the notice port's half for the two
 * account kinds. The chat is the record's; the agent and runtime are its
 * latest run's; the account's name is the usage store's.
 *
 * @param record - The checked notice record, keyed by its chat.
 * @returns Whether it was an account notice this raised.
 */
export function writeAccountNotice(record: ComputerRecordOf<'notice'>): boolean {
  const { notice, chatId } = record;
  if (
    notice.notificationKind !== 'account.limited' &&
    notice.notificationKind !== 'account.reset'
  ) {
    return false;
  }
  if (chatId === undefined) return false;
  const run = reads?.lastRunOf(chatId);
  if (notice.notificationKind === 'account.limited') {
    // The automatic move planned for this chat could not happen (spec
    // `claude-account-fleet` D9): its own dedupe key, so the account's first
    // notice does not swallow it.
    void notify('account.limited', {
      ...accountLimitedPayload(chatId, run, {
        accountId: notice.accountId,
        window: notice.window,
        resetsAt: notice.resetsAt,
        since: notice.since,
        accountPath: notice.accountPath ?? null,
      }),
      autoMoveFailed: true,
    });
    return true;
  }
  // Once per account and reset, whichever waiting chat confirmed it first
  // (spec `claude-account-fleet` D9). The chat's own runtime: Codex's and
  // OpenCode's accounts are not Claude Code's (DOR-2475).
  const runtime = ledgerRuntimeOf(run);
  void notify('account.reset', {
    sessionId: chatId,
    accountId: notice.accountId,
    accountLabel: accountLabelOf(runtime, notice.accountId, notice.accountPath),
    pausedCount: notice.pausedCount,
    resetsAt: notice.resetsAt,
    resetConfirmedAt: notice.resetConfirmedAt,
    ...(!notice.accountId && notice.accountPath
      ? { accountRef: accountRefOf(notice.accountPath) }
      : {}),
    ...(run?.agentId ? { agentId: run.agentId } : {}),
  });
  return true;
}

/**
 * Whether a run is positively unmarked, so its failure is its agent's own to
 * chase (DOR-3036). It reads the run's own frozen marks, never the chat's
 * marks now. Marks that cannot be read, or a run that froze none, count as
 * marked: one that never started, and one whose turn level this process no
 * longer held when it ended (it started before a restart, or its level was
 * pushed out of memory). Failing closed is the point (security M6).
 *
 * @param run - The run that failed.
 */
function positivelyUnmarked(run: TurnRun): boolean {
  try {
    const marks = reads?.frozenMarksOf(run.id);
    if (marks !== undefined) return !hasMarks(marks);
    // A refused launch never started, so it froze nothing: routine, not worth a line.
    if (run.startedAt !== null) {
      logger.warn('[run-lifecycle] a failed run froze no marks; nobody is woken', {
        runId: run.id,
      });
    }
  } catch (err) {
    logger.warn('[run-lifecycle] could not read a failed run’s marks; nobody is woken', {
      runId: run.id,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return false;
}

/** The most runs whose ending this process remembers telling, oldest dropped first. */
const TOLD_CAP = 2_000;

/** The run statuses an ending is read at. */
const ENDED = new Set<TurnRun['status']>(['ended', 'settled']);

/** The run statuses that mean the chat's next turn began. */
const BEGUN = new Set<TurnRun['status']>(['started', 'running']);

/**
 * Watch every run's ending and raise what it implies.
 *
 * @param opts.watch - The space face's run watch (`turnPort().watch`), every run.
 * @param opts.reads - What the emitter reads of other domains.
 * @returns An unsubscribe function.
 */
export function watchRunLifecycle(opts: {
  watch: (hear: (run: TurnRun) => void) => () => void;
  reads: RunLifecycleReads;
}): () => void {
  reads = opts.reads;
  /** When each chat's CURRENT error episode started, and its run's agent. Absent when it is fine. */
  const episodes = new Map<string, { since: string; agentId: string | null }>();
  /** Runs whose ending was told, so a later move of the same run tells nothing again. */
  const told = new Set<string>();

  function ended(run: TurnRun): void {
    if (told.has(run.id)) return;
    told.add(run.id);
    if (told.size > TOLD_CAP) told.delete(told.values().next().value!);
    const chatId = run.sessionId;

    if (run.ending === 'limited') {
      // The turn stopped because the account ran out of usage (spec
      // claude-account-fleet D4). That is not breakage: it ends on its own at a
      // known time, so it is told once per ACCOUNT episode and arms no
      // `session.error` escalation.
      const limit = reads?.limitOf(chatId);
      if (!limit) {
        logger.warn('[run-lifecycle] a run ended limited with no stored limit', { chatId });
        return;
      }
      void notify('account.limited', accountLimitedPayload(chatId, run, limit));
      return;
    }

    if (run.ending !== 'failed' && run.ending !== 'refused') return;
    // A beat's own failure feeds its health check and the record, never a
    // person's notifications (spec `heartbeats` §7.4). Its origin says so even
    // when the beat's own marker was cleared at its settle.
    if (run.origin?.kind === 'heartbeat' || isBeatTurn(chatId)) return;
    // Nor a task's run: its failure is on its run row and in its `run.completed`.
    if (run.origin?.kind === 'schedule') return;
    // A turn of its own failed outside a beat: its beat looks, once a day per
    // chat (spec `heartbeats` §3.3). Only a run that is positively unmarked
    // wakes, and only the run's own agent (security M6): a teammate-marked hop
    // refused at the seam must not come back as an unmarked beat (DOR-3036).
    if (run.agentId && positivelyUnmarked(run)) {
      wakeAgent(run.agentId, { type: 'turn-failed', eventId: chatId, source: chatId });
    }
    // A new episode begins, and this is the only place its identity is minted.
    if (episodes.has(chatId)) return;
    const since = new Date().toISOString();
    episodes.set(chatId, { since, agentId: run.agentId });
    armEscalation('session.error', sessionErrorPayload(chatId, since, run.agentId));
  }

  function begun(run: TurnRun): void {
    const episode = episodes.get(run.sessionId);
    if (!episode) return;
    episodes.delete(run.sessionId);
    void resolveStanding(
      'session.error',
      sessionErrorPayload(run.sessionId, episode.since, episode.agentId),
      { outcome: 'cleared' }
    );
  }

  const stopWatching = opts.watch((run) => {
    if (ENDED.has(run.status)) ended(run);
    else if (BEGUN.has(run.status)) begun(run);
  });

  // A re-key MOVES an episode to the chat's new id rather than dropping it: an
  // escalation armed under the old id would otherwise keep a timer nothing can
  // resolve, beside a second one armed under the new (DOR-2136). Heard only
  // once the re-key committed.
  const stopRekeys = onChatRekeyed((fromChatId, toChatId) => {
    const episode = episodes.get(fromChatId);
    if (!episode) return;
    episodes.delete(fromChatId);
    cancelEscalationByKey(
      notificationEntry('session.error').dedupeKey(
        sessionErrorPayload(fromChatId, episode.since, episode.agentId)
      )
    );
    episodes.set(toChatId, episode);
    armEscalation('session.error', sessionErrorPayload(toChatId, episode.since, episode.agentId));
  });

  return () => {
    stopWatching();
    stopRekeys();
    reads = undefined;
  };
}
