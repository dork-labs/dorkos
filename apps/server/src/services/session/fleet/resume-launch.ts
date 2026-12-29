/**
 * An account's automatic resume starts through the turn port (spec
 * `turns-survive-restarts` §3.9, T6e, DOR-5511).
 *
 * - **It waits.** `start()`, `unattended`, under `account-resume`: a full
 *   machine, a busy chat or a paused agent holds it as a waiting run, which
 *   starts by itself when it may. The 60-second retry is gone.
 * - **Its words have a source**, `account-resume:<chat>:<reset>`, which
 *   rebuilds the fixed prompt only while the chat's plan still waits for that
 *   reset. After a restart a hand-over that reads no words cancels the run.
 * - **One resume per reset.** The mark (`markAutoResumed`) is set when the run
 *   is saved and rolled back whenever the run is cancelled before a turn
 *   (`endedWithoutTurn`), so a reset whose run never ran is tried again.
 * - **It lives no longer than its plan.** When the plan stops waiting, the run
 *   is taken back (`withdraw`).
 *
 * Only a test server, built with no port, takes the launch path directly
 * (DOR-5523 removes that path). Turn code: the port is handed in, never imported.
 *
 * @module services/session/fleet/resume-launch
 */
import { ACCOUNT_RESUME_PROMPT } from '@dorkos/shared/account-usage';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import { logger } from '../../../lib/logger.js';
import { dispatchSessionMessage, isSessionLaunchRefusal } from '../launch/launch-session.js';
import type { RoomSessionPlacePort } from '../../workspace/room-session-place.js';
import type { MeshCore } from '@dorkos/mesh';
import type { CarryOverTurns } from './carry-over-launch.js';
import { readStoredLimit } from './limit-plans.js';
import type { StoredSessionLimit } from './session-limit-store.js';

/** The source kind an account's resume keeps its words under. */
export const ACCOUNT_RESUME_SOURCE = 'account-resume';

/** Where a resume's words wait, as the port's word sources read them. */
export interface ResumeWordSource {
  /** The fixed prompt while the plan still waits for that reset, else nothing. */
  read(id: string, run: { sessionId: string }): string | undefined;
  /** The run was cancelled before a turn: roll the reset's mark back. */
  endedWithoutTurn(id: string, run: { sessionId: string }): void;
}

/** The turn port's space face, as a resume reads it. */
export interface ResumeRunPort {
  /** Save a run; it is handed over when admission lets it. */
  start(input: StartTurnInput): { runId: string };
  /** Take back a run that has not begun. */
  withdraw(runId: string, why: string): boolean;
  /** Read a run's words back from the resume's source. */
  registerSource(kind: string, source: ResumeWordSource): () => void;
}

/** The episode an automatic resume is recorded against: its reset, else its start. */
export function resumeKeyOf(stored: StoredSessionLimit): string {
  return stored.limit.resetsAt ?? stored.limit.since;
}

/** The source's own id for one chat's resume after one reset. */
function sourceIdOf(sessionId: string, reset: string): string {
  return `${sessionId}:${reset}`;
}

/** The chat and the reset a source id names. */
function parseSourceId(id: string): { sessionId: string; reset: string } | undefined {
  const colon = id.indexOf(':');
  if (colon <= 0) return undefined;
  return { sessionId: id.slice(0, colon), reset: id.slice(colon + 1) };
}

/** Whether a chat's plan still waits for this reset. */
function stillWaitsFor(sessionId: string, reset: string): boolean {
  const stored = readStoredLimit(sessionId);
  return (
    stored !== undefined &&
    stored.limit.plan.mode === 'waiting' &&
    !stored.claimedBy &&
    resumeKeyOf(stored) === reset
  );
}

/** The one-resume-per-reset mark (`session_metadata.last_auto_resume_for`), as its owner keeps it. */
export interface ResumeMarks {
  /** The reset a chat was last resumed for, or null for none. */
  last(sessionId: string): string | null;
  /** Record the reset a chat was resumed for, or null to say none. */
  mark(sessionId: string, reset: string | null): void;
}

/**
 * The resume's word source (§3.9): the prompt while its plan waits; the
 * reset's mark rolled back on a cancel before a turn.
 *
 * @param marks - Where the mark is kept.
 */
export function resumeWordsOver(marks: ResumeMarks): ResumeWordSource {
  return {
    read(id) {
      const named = parseSourceId(id);
      return named && stillWaitsFor(named.sessionId, named.reset)
        ? ACCOUNT_RESUME_PROMPT
        : undefined;
    },
    endedWithoutTurn(id) {
      const named = parseSourceId(id);
      if (!named) return;
      // Only this reset's mark: one a later reset wrote stays.
      if (marks.last(named.sessionId) !== named.reset) return;
      marks.mark(named.sessionId, null);
    },
  };
}

/** The resume's run, by chat, while it may still be taken back. */
const pendingRuns = new Map<string, string>();

/**
 * Take back a chat's resume run that has not begun: its plan stopped waiting
 * (the person's own message, a continue, a cancel). A run already begun is
 * left to run.
 *
 * @param port - The space face, when the run record is wired.
 * @param sessionId - The chat.
 */
export function withdrawResume(port: ResumeRunPort | undefined, sessionId: string): void {
  const runId = pendingRuns.get(sessionId);
  if (runId === undefined) return;
  pendingRuns.delete(sessionId);
  port?.withdraw(runId, 'plan_stopped_waiting');
}

/** Forget every pending resume run (shutdown and tests). */
export function clearPendingResumes(): void {
  pendingRuns.clear();
}

/** What sending a resume needs. */
export interface ResumeSend {
  stored: StoredSessionLimit;
  /** The reset's mark before this resume, restored when nothing was saved. */
  previous: string | null;
  cwd: string | undefined;
  /** The bound a turn nobody asked for carries (`ceilingForCarryOn`). */
  hold: Pick<MessageOpts, 'permissionCeiling' | 'continuationHold' | 'continues'> & {
    carriedMarks?: { outsider: true };
  };
  port: ResumeRunPort | undefined;
  marks: ResumeMarks;
  launch: {
    meshCore: MeshCore | undefined;
    roomSessionPlace: RoomSessionPlacePort | undefined;
    turns?: Pick<CarryOverTurns, 'staysOn'>;
  };
}

/**
 * Save the chat's one automatic resume for this reset: through the port when
 * it is wired, else (a test server) the launch path directly. The mark is set
 * first, in the same step, and restored when nothing was saved.
 *
 * A chat that stays on a computer its agent has left takes no turn (W18):
 * nothing is saved, and the mark stays, so this reset never resumes it later.
 *
 * @param send - The chat, its reset's earlier mark, and the port.
 * @returns Whether a run was saved (or, directly, a turn accepted).
 */
export async function sendResume(send: ResumeSend): Promise<boolean> {
  const { stored, previous, cwd, port, hold, marks } = send;
  const sessionId = stored.sessionId;
  const reset = resumeKeyOf(stored);
  marks.mark(sessionId, reset);
  if (send.launch.turns?.staysOn?.(sessionId)) {
    logger.info('[resume] the chat stays on a computer its agent left; not resumed', { sessionId });
    return false;
  }
  try {
    if (port) {
      const ref = `${ACCOUNT_RESUME_SOURCE}:${sourceIdOf(sessionId, reset)}`;
      const { runId } = port.start({
        sessionId,
        content: ACCOUNT_RESUME_PROMPT,
        // The session is already bound: its own row is its power.
        origin: { kind: 'account-resume' },
        tier: 'owner',
        ...(cwd ? { cwd } : {}),
        // Nobody typed it: it counts toward the cap, and runs like a timer-fired
        // schedule, so an approval card never waits on nobody.
        unattended: true,
        sourceRef: ref,
        startKey: ref,
        ...hold,
      });
      pendingRuns.set(sessionId, runId);
      return true;
    }
    const result = await dispatchSessionMessage({
      origin: { kind: 'account-resume' },
      sessionId,
      request: { content: ACCOUNT_RESUME_PROMPT, ...(cwd ? { cwd } : {}) },
      clientId: 'account-resume',
      meshCore: send.launch.meshCore,
      roomSessionPlace: send.launch.roomSessionPlace,
      unattended: true,
      ...hold,
    });
    if (!isSessionLaunchRefusal(result) && result.accepted) return true;
    logger.warn('[resume] the automatic resume was refused; the session is ready', {
      sessionId,
      ...(isSessionLaunchRefusal(result) ? { refused: result.refused } : {}),
    });
  } catch (err) {
    logger.warn('[resume] could not send the automatic resume; the session is ready', {
      sessionId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
  marks.mark(sessionId, previous);
  return false;
}
