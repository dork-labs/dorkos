/**
 * Core's automatic handoff (spec `claude-account-fleet` D9 "Automatic
 * handoff"): when the account advisor answers a limit with `auto` for a
 * session it did NOT claim, core moves the work itself.
 *
 * - **One timer per session**, armed whenever an unclaimed `auto` plan is
 *   written and cleared by any plan that replaces it (a wait, a cancel, a
 *   person's continue). The session's next turn deletes its row, so a timer
 *   that fires after it finds nothing to do. Timers do not survive a restart:
 *   at boot a stored `auto` plan reads `ask`.
 * - **At `fireAt`** core re-ranks as the advisor (`caller: 'advisor'`); if the
 *   target is still eligible and the launch cap (`AGENT_LAUNCH_MAX_LIVE`) has
 *   room, it carries the work over, unattended. Otherwise the plan drops to
 *   `ask` and `account.limited` is raised again, saying it could not move it
 *   automatically.
 * - **At most one automatic carry-over per limit episode**, and it shares the
 *   episode's in-flight marker with a person's continue, so a person's click
 *   racing the timer starts one session.
 *
 * A CLAIMED session's `auto` plan is flow's to run; core only settles it
 * (`armClaimedHandoff` in `limit-plans.ts`).
 *
 * **Core's own plan for an agent's chat** ({@link installAgentLimitMoves}).
 * Admission's account step (DOR-5190) moves an agent's run before it starts;
 * nothing moved a chat whose account ran out in the middle of a turn. Its
 * limit was planned `ask` unless a mini app's advisor answered `auto`, and an
 * `ask` waits for a person: an agent's lead chat sat 87 hours on an out
 * account with three others free. So core writes such a chat an `auto` plan
 * itself, and the timer above carries the work on in a new chat on that
 * account, with a summary. Only an agent's work ({@link movesByItself}):
 * never a person's own chat, one that can only wait (`carryOver: false`), one
 * a mini app claimed, a plan anyone decided, or one whose move a person
 * cancelled ({@link personKeptChat}). The account is the injected
 * `pickTarget`'s. A chat already waiting when an account frees up, a setting
 * changes or the server starts is found by a sweep: on install, on each
 * injected trigger and every {@link AGENT_LIMIT_SWEEP_MS}. A move whose fire
 * failed (its plan went back to `ask`) is tried again only by a later sweep,
 * at most {@link AGENT_MOVE_MAX_TRIES} times per limit.
 *
 * @module services/session/fleet/auto-handoff
 */
import type { ContinueSessionResponse } from '@dorkos/shared/schemas';
import { logger } from '../../../lib/logger.js';
import type { ActivityService } from '../../record/activity/activity-service.js';
import { mayAutoPick, rankAccounts } from '../../core/usage/account-ranking.js';
import { notifyAutoMoveFailed } from '../../notifications/emitters/session-lifecycle.js';
import type { MeshCore } from '@dorkos/mesh';
import type { RoomSessionPlacePort } from '../../workspace/room-session-place.js';
import { isAgentLaunchCapFull } from '../launch/launch-session.js';
import { carryOverSession, unpointedCarryOver } from './carry-over.js';
import type { CarryOverTurns } from './carry-over-launch.js';
import {
  ContinueError,
  continueInFlight,
  episodeKey,
  trackContinue,
} from './continue-in-flight.js';
import {
  LIMIT_RUNTIME,
  PlanChangedError,
  cwdOf,
  isClaudeCodeLimitNow,
  launchOriginOf,
  limitClock,
  mayCarryOver,
  onLimitPlanWritten,
  readStoredLimit,
  writePlan,
} from './limit-plans.js';
import { movesByItself } from './limit-state.js';
import { getSessionLimitStore, type StoredSessionLimit } from './session-limit-store.js';

/** What the handoff needs from the app, read at the moment it fires. */
export interface AutoHandoffDeps {
  /** The Activity feed writer, when the server has one. */
  activity: () => ActivityService | undefined;
  /** Mesh, the room port and the turn port the move starts through (T6e), for the launch. */
  launchDeps: () => {
    meshCore: MeshCore | undefined;
    roomSessionPlace: RoomSessionPlacePort | undefined;
    turns?: CarryOverTurns;
  };
}

let deps: AutoHandoffDeps | undefined;

/** One timer per session row, with the plan it was armed for. */
const autoTimers = new Map<string, { timer: NodeJS.Timeout; since: string; fireAt: string }>();

function clearAutoTimer(sessionId: string): void {
  const armed = autoTimers.get(sessionId);
  if (armed) clearTimeout(armed.timer);
  autoTimers.delete(sessionId);
}

/**
 * Keep the session's timer in step with a plan just written: armed for an
 * unclaimed `auto` plan, cleared for anything else. Re-writing the same plan
 * (a state refresh) keeps the timer it has.
 */
function syncAutoTimer(stored: StoredSessionLimit): void {
  const plan = stored.limit.plan;
  // Only a Claude Code session carries over today: another runtime's limit
  // never gets a timer, whatever its plan says.
  if (plan.mode !== 'auto' || stored.claimedBy || !isClaudeCodeLimitNow(stored)) {
    clearAutoTimer(stored.sessionId);
    return;
  }
  const armed = autoTimers.get(stored.sessionId);
  if (armed && armed.since === stored.limit.since && armed.fireAt === plan.fireAt) return;
  clearAutoTimer(stored.sessionId);
  const delay = Math.max(0, Date.parse(plan.fireAt) - limitClock().getTime());
  const since = stored.limit.since;
  const timer = setTimeout(() => {
    autoTimers.delete(stored.sessionId);
    // A failure is already logged, told and written as `ask`.
    void fireAutoHandoff(stored.sessionId, since, plan.fireAt).catch(() => undefined);
  }, delay);
  timer.unref?.();
  autoTimers.set(stored.sessionId, { timer, since, fireAt: plan.fireAt });
}

/**
 * Could not move it: the plan goes back to `ask` (only while it is still the
 * `auto` plan that fired), and the person is told again.
 */
async function autoHandoffFailed(fired: StoredSessionLimit, reason: string): Promise<never> {
  const fireAt = fired.limit.plan.mode === 'auto' ? fired.limit.plan.fireAt : undefined;
  let asked: StoredSessionLimit | undefined;
  let latest = readStoredLimit(fired.sessionId);
  for (let attempt = 1; latest && attempt <= 3; attempt++) {
    const plan = latest.limit.plan;
    if (
      latest.limit.since !== fired.limit.since ||
      plan.mode !== 'auto' ||
      plan.fireAt !== fireAt
    ) {
      break;
    }
    try {
      asked = await writePlan(latest, { mode: 'ask' });
      break;
    } catch (err) {
      if (!(err instanceof PlanChangedError)) throw err;
      latest = readStoredLimit(fired.sessionId);
    }
  }
  logger.info('[auto-handoff] could not move the session automatically; it asks the person', {
    sessionId: fired.sessionId,
    reason,
  });
  if (asked) notifyAutoMoveFailed(asked.sessionId, cwdOf(asked), asked.limit);
  throw new ContinueError(
    409,
    'AUTO_MOVE_FAILED',
    'The automatic move could not start. Choose an account to continue on.'
  );
}

/** Whether the advisor, asked again now, still offers `target` as eligible. */
async function targetStillEligible(stored: StoredSessionLimit, target: string): Promise<boolean> {
  try {
    const ranking = await rankAccounts({
      purpose: 'continue',
      caller: 'advisor',
      cwd: cwdOf(stored) ?? '',
      runtime: LIMIT_RUNTIME,
      sessionId: stored.sessionId,
      ...(stored.limit.accountId ? { excludeAccountId: stored.limit.accountId } : {}),
    });
    return ranking.accounts.some(
      (a) => a.runtime === LIMIT_RUNTIME && a.id === target && mayAutoPick(a)
    );
  } catch (err) {
    logger.warn('[auto-handoff] could not rank accounts for an automatic move', {
      sessionId: stored.sessionId,
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Fire an unclaimed session's `auto` plan: re-rank (as the advisor), and carry
 * the work over unattended when the target is still eligible and the launch cap
 * has room; otherwise drop to `ask` and tell the person again.
 *
 * @param sessionId - The session's row id.
 * @param since - The episode the timer was armed for.
 * @param fireAt - The plan's `fireAt` the timer was armed for.
 * @returns The new session, `undefined` when there was nothing to fire.
 * @throws {ContinueError} `AUTO_MOVE_FAILED` when it could not move it.
 * @internal Exported for tests; the timer calls it.
 */
export function fireAutoHandoff(
  sessionId: string,
  since: string,
  fireAt: string
): Promise<ContinueSessionResponse | undefined> {
  const stored = readStoredLimit(sessionId);
  const plan = stored?.limit.plan;
  if (
    !deps ||
    !stored ||
    stored.limit.since !== since ||
    plan?.mode !== 'auto' ||
    plan.fireAt !== fireAt ||
    stored.claimedBy ||
    !isClaudeCodeLimitNow(stored) ||
    // Already moved; only the pointer is still being retried.
    unpointedCarryOver(stored)
  ) {
    return Promise.resolve(undefined);
  }
  // At most one automatic carry-over per episode: it fires only while the plan
  // is still this very `auto` (same episode, same `fireAt`), and every way a
  // fire ends rewrites that plan (`continued`, or `ask`).
  const key = episodeKey(stored);
  // A person's continue is already moving it: that one wins. If it fails, the
  // plan is still this `auto` with its time past, so fire then (re-checked).
  const pending = continueInFlight(key);
  if (pending) {
    return pending.then(
      () => undefined,
      () => fireAutoHandoff(sessionId, since, fireAt)
    );
  }
  const { activity, launchDeps } = deps;
  const target = plan.target;
  // Marked in flight in this same synchronous step, like a person's continue.
  return trackContinue(
    key,
    (async (): Promise<ContinueSessionResponse> => {
      if (!mayCarryOver(stored)) return autoHandoffFailed(stored, 'launch origin');
      if (isAgentLaunchCapFull()) return autoHandoffFailed(stored, 'launch cap full');
      if (!(await targetStillEligible(stored, target))) {
        return autoHandoffFailed(stored, 'target no longer eligible');
      }
      try {
        const newSessionId = await carryOverSession({
          source: stored,
          targetAccountId: target,
          by: 'advisor',
          launch: launchDeps(),
          activity: activity(),
        });
        return { sessionId: newSessionId };
      } catch (err) {
        return autoHandoffFailed(stored, err instanceof Error ? err.message : String(err));
      }
    })()
  );
}

/**
 * Start core's automatic handoff: arm a timer for every unclaimed `auto` plan
 * written from now on.
 *
 * @param opts - What a handoff needs from the app, read when it fires.
 * @returns A function that stops it and clears every timer.
 */
export function installAutoHandoff(opts: AutoHandoffDeps): () => void {
  deps = opts;
  const stopListening = onLimitPlanWritten(syncAutoTimer);
  return () => {
    stopListening();
    for (const id of [...autoTimers.keys()]) clearAutoTimer(id);
    deps = undefined;
  };
}

// === Core's own plan for an agent's chat ===

/** How long after core plans an agent chat's move it fires: the countdown a person may cancel. */
export const AGENT_MOVE_DELAY_MS = 10_000;

/** How often every agent chat still waiting on an out account is looked at again. */
export const AGENT_LIMIT_SWEEP_MS = 5 * 60_000;

/** The least time between two sweeps a trigger starts. */
const SWEEP_GAP_MS = 30_000;

/** How many moves core plans for one agent chat's limit before it leaves the chat to a person. */
export const AGENT_MOVE_MAX_TRIES = 3;

/** What core's own plan for an agent's chat needs from the app. */
export interface AgentLimitMoveDeps {
  /**
   * The account the limited chat moves to now, by its registry id, or `null`
   * when no account may take it. Never the chat's own.
   */
  pickTarget: (stored: StoredSessionLimit) => Promise<string | null>;
  /** Signals that an account may have room again (a usage reading, a settings change); each returns its stop. */
  triggers?: ReadonlyArray<(onChange: () => void) => () => void>;
  /** How often to sweep regardless; {@link AGENT_LIMIT_SWEEP_MS} by default. */
  sweepMs?: number;
}

let moveDeps: AgentLimitMoveDeps | undefined;

/** Per chat: the limit episode, how many moves core planned for it, and whether a person kept it. */
const agentEpisodes = new Map<string, { since: string; tries: number; kept: boolean }>();

/** Chats whose move is being decided now, so a trigger and a write never decide twice. */
const deciding = new Set<string>();

let sweepTimer: NodeJS.Timeout | undefined;
let lastSweepAt = 0;

function agentEpisodeOf(stored: StoredSessionLimit) {
  const known = agentEpisodes.get(stored.sessionId);
  if (known && known.since === stored.limit.since) return known;
  const fresh = { since: stored.limit.since, tries: 0, kept: false };
  agentEpisodes.set(stored.sessionId, fresh);
  return fresh;
}

/** Whether nobody decided this limit and it is an agent's chat, to move by itself. */
function waitsForADecision(stored: StoredSessionLimit): boolean {
  const plan = stored.limit.plan;
  return (
    plan.mode === 'ask' &&
    plan.carryOver !== false &&
    !stored.claimedBy &&
    isClaudeCodeLimitNow(stored) &&
    movesByItself(launchOriginOf(stored.sessionId))
  );
}

/**
 * Plan the move for one agent chat, when it may move and an account can take
 * it. `fromSweep` lets a move whose fire failed be tried again.
 */
async function considerAgentMove(read: StoredSessionLimit, fromSweep: boolean): Promise<void> {
  if (!moveDeps || deciding.has(read.sessionId) || !waitsForADecision(read)) return;
  const episode = agentEpisodeOf(read);
  if (episode.kept || episode.tries >= AGENT_MOVE_MAX_TRIES) return;
  // A failed fire writes `ask` again: only a later sweep tries once more.
  if (episode.tries > 0 && !fromSweep) return;
  const { pickTarget } = moveDeps;
  deciding.add(read.sessionId);
  try {
    const target = await pickTarget(read);
    if (target === null || target === read.limit.accountId) return;
    const latest = readStoredLimit(read.sessionId);
    if (!latest || latest.limit.since !== read.limit.since || !waitsForADecision(latest)) return;
    if (episode.kept) return;
    episode.tries += 1;
    const fireAt = new Date(limitClock().getTime() + AGENT_MOVE_DELAY_MS).toISOString();
    await writePlan(latest, { mode: 'auto', target, fireAt });
    logger.info('[auto-handoff] an agent’s chat out of usage moves to another account', {
      sessionId: latest.sessionId,
      from: latest.limit.accountId,
      to: target,
      attempt: episode.tries,
    });
  } catch (err) {
    // A newer decision landed first: it stands.
    if (err instanceof PlanChangedError) return;
    logger.warn('[auto-handoff] could not plan an agent chat’s move; it waits', {
      sessionId: read.sessionId,
      err: err instanceof Error ? err.message : String(err),
    });
  } finally {
    deciding.delete(read.sessionId);
  }
}

/**
 * Look at every chat waiting on an out account and plan a move for each agent
 * chat an account can take now.
 *
 * @internal Exported for tests; the installed sweep calls it.
 */
export async function sweepAgentLimits(): Promise<void> {
  const store = getSessionLimitStore();
  if (!moveDeps || !store) return;
  // This sweep answers any that was asked for.
  if (sweepTimer) clearTimeout(sweepTimer);
  sweepTimer = undefined;
  lastSweepAt = limitClock().getTime();
  const rows = store.list();
  for (const id of [...agentEpisodes.keys()]) {
    if (!rows.some((row) => row.sessionId === id)) agentEpisodes.delete(id);
  }
  for (const stored of rows) await considerAgentMove(stored, true);
}

/** Sweep soon, at most once per {@link SWEEP_GAP_MS}. */
function requestSweep(): void {
  if (!moveDeps || sweepTimer) return;
  const delay = Math.max(0, lastSweepAt + SWEEP_GAP_MS - limitClock().getTime());
  sweepTimer = setTimeout(() => {
    sweepTimer = undefined;
    void sweepAgentLimits();
  }, delay);
  sweepTimer.unref?.();
}

/**
 * A person cancelled this chat's move: core leaves it where it is for the
 * rest of this limit.
 *
 * @param sessionId - The chat's limit row id.
 * @param since - The limit episode the person decided on.
 */
export function personKeptChat(sessionId: string, since: string): void {
  if (!moveDeps) return;
  agentEpisodes.set(sessionId, { since, tries: AGENT_MOVE_MAX_TRIES, kept: true });
}

/**
 * Start moving agents' chats off out accounts by themselves: each `ask` plan
 * written from now on, and a sweep now, on each trigger and periodically.
 * Install after the continue service, whose timer fires each move.
 *
 * @param opts - The account pick, the signals that an account may have room, and the sweep period.
 * @returns A function that stops it.
 */
export function installAgentLimitMoves(opts: AgentLimitMoveDeps): () => void {
  moveDeps = opts;
  const stops = [
    onLimitPlanWritten((stored) => void considerAgentMove(stored, false)),
    ...(opts.triggers ?? []).map((subscribe) => subscribe(requestSweep)),
  ];
  const interval = setInterval(requestSweep, opts.sweepMs ?? AGENT_LIMIT_SWEEP_MS);
  interval.unref?.();
  requestSweep();
  return () => {
    for (const stop of stops) stop();
    clearInterval(interval);
    if (sweepTimer) clearTimeout(sweepTimer);
    sweepTimer = undefined;
    lastSweepAt = 0;
    agentEpisodes.clear();
    deciding.clear();
    moveDeps = undefined;
  };
}
