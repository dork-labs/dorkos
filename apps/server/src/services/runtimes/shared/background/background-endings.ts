/**
 * The one hook every runtime calls when DorkOS itself ends a chat's background
 * work (DOR-3844): at the four-hour ceiling, to reclaim a slot for another
 * chat, on an agent's pause, or when this computer unlinks from DorkOS
 * credits. Claude Code calls it from its warm-process wiring
 * (`claude-code/sessions/dispatch/session-timers.ts`), Codex from its
 * background tracker and transport.
 *
 * Startup connects what an ending owes (`session/turn-cutoff/background-ended.ts`):
 * the one-time note to the chat's next turn, the saved line the chat shows,
 * and for the ceiling one wake so that turn comes. Runtimes
 * depend on this hook only, never on the session side.
 *
 * Each ending is reported twice under one key (chat, reason, `at`): first
 * `pending`, BEFORE the work is closed, so the fact is saved even if the
 * server dies mid-close; then its outcome once known. A settled report with
 * no jobs (everything had just ended on its own) withdraws the pending line.
 * A pending report with no jobs is dropped: an idle end, or a process held
 * only by timers, has no line to show.
 *
 * @module services/runtimes/shared/background/background-endings
 */
import type { BackgroundEnding } from '@dorkos/shared/agent-runtime';
import { logError, logger } from '../../../../lib/logger.js';

/** What an ending owes: the note and the saved line. */
export type BackgroundEndingReporter = (ending: BackgroundEnding) => void | Promise<void>;

let reporter: BackgroundEndingReporter | undefined;

/**
 * Connect what each ending owes (startup), or disconnect it.
 *
 * @param next - The reporter, or `undefined`.
 */
export function connectBackgroundEndingReporter(next: BackgroundEndingReporter | undefined): void {
  reporter = next;
}

/**
 * Report that DorkOS ended a chat's background work. Never throws: the work
 * has already ended, and only its line or note could be lost.
 *
 * @param ending - What ended, why, and whether all of it stopped.
 */
export function reportBackgroundEnded(ending: BackgroundEnding): void {
  if (!reporter || (ending.jobs <= 0 && ending.outcome === 'pending')) return;
  const warn = (err: unknown) =>
    logger.warn('[background-endings] could not report an ending', {
      sessionId: ending.sessionId,
      reason: ending.reason,
      ...logError(err),
    });
  try {
    void Promise.resolve(reporter(ending)).catch(warn);
  } catch (err) {
    warn(err);
  }
}

/** What a stopped turn's own background work owes: the note to the chat's next turn. */
export type TurnWorkStoppedReporter = (stopped: {
  sessionId: string;
  jobs: number;
  at: number;
}) => void;

let turnWorkReporter: TurnWorkStoppedReporter | undefined;

/**
 * Connect what a stopped turn's own work owes (startup), or disconnect it.
 *
 * @param next - The reporter, or `undefined`.
 */
export function connectTurnWorkStoppedReporter(next: TurnWorkStoppedReporter | undefined): void {
  turnWorkReporter = next;
}

/**
 * Report that a Stop ended background jobs its own turn started (DOR-3285), so
 * the chat's next turn is told they will never report. Never throws.
 *
 * @param sessionId - The chat, in any id it is known by.
 * @param jobs - How many jobs the Stop ended.
 */
export function reportTurnWorkStopped(sessionId: string, jobs: number): void {
  if (!turnWorkReporter || jobs <= 0) return;
  try {
    turnWorkReporter({ sessionId, jobs, at: Date.now() });
  } catch (err) {
    logger.warn('[background-endings] could not report a stopped turn’s work', {
      sessionId,
      ...logError(err),
    });
  }
}
