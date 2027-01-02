/**
 * The session a STICKY scheduled task resumes every fire on (DOR-1571).
 *
 * A non-sticky run is isolated: it gets a session of its own, so each fire
 * starts a fresh conversation that remembers nothing. A sticky task instead
 * RESUMES one lasting conversation across every run, so the agent accumulates
 * context — "since I last ran, here is what changed". This module owns the two
 * decisions that difference turns into: which session id a run resumes, and
 * whether it resumes at all.
 *
 * ## Why the resume target is the REAL SDK id, captured from the prior run
 *
 * A tempting shortcut is a synthetic id derived from the task (`sticky-<taskId>`)
 * and reused every run. It cannot work, and the failure is silent. The Claude
 * Code SDK mints its OWN session id on the first turn and the runtime remaps the
 * session to it (`system-event-mapper.ts`); the transcript on disk is written
 * under that UUID, never under the id we passed in. Resume targets
 * `session.sdkSessionId` (`launch-resolver.ts`), so resuming a synthetic id looks
 * for a `{synthetic}.jsonl` that does not exist — and the runtime quietly retries
 * as a brand-new session with empty context (`message-sender.ts`,
 * `isResumeFailure`). Sessions are idle-reaped after minutes and lost on restart,
 * so an hourly or daily task — the whole use case — would resume nothing.
 *
 * So the resume target is the runtime's own session id, captured after each run
 * (`getInternalSessionId`) and persisted as that run's `TaskRun.sessionId`. The
 * next fire reads it back (`latestStickyRun`) and resumes it, which the
 * runtime can genuinely rehydrate from `{id}.jsonl` cold. Storing the real id on
 * the run row also makes "click any sticky run → open its conversation" work
 * after eviction, since the row now names the actual transcript.
 *
 * ## Why a fresh run does not simply reuse the run's id
 *
 * It used to, and that made the run's session reachable by nobody. Every session
 * route validates its `:id` as a UUID (`lib/route-utils.ts`, `parseSessionId`),
 * and a run id is a ULID — so the event stream, the approval routes and the
 * snapshot all answered `400` for the one session the run was actually on. A
 * "Run now" the person was watching could raise an approval card that no window
 * could open and no request could answer. A fresh UUID costs nothing (the id is
 * minted once per dispatch and carried to whichever path runs it) and puts a
 * task run's session on exactly the same footing as every other session.
 *
 * @module services/tasks/session/sticky-session
 */
import { randomUUID } from 'node:crypto';
import type { Task } from '@dorkos/shared/types';
import { forwardedRuntimeOf } from '@dorkos/shared/wire/reads';
import type { RunSessionBinding, RunSessionStore } from './run-session-store.js';

/** The store method {@link resolveRunSession} needs — the resume-target lookup. */
export interface StickySessionLookup {
  /**
   * The task's most recent run that actually ran a turn: the real SDK session id
   * to resume, and the runtime it ran on. `null` for a task that has never run.
   */
  latestStickyRun(taskId: string): { sessionId: string; runtime: string | null } | null;
}

/** Dispatch also reads the durable owner before resuming any history. */
interface RunSessionLookup extends StickySessionLookup {
  getRunSessionBinding(sessionId: string): RunSessionBinding | null;
  /** Which computer an agent runs on now. */
  readonly runSessions: Pick<RunSessionStore, 'elsewhere'>;
}

/** Which session a run runs on, and whether it resumes existing history. */
export interface RunSession {
  /**
   * The session id the turn runs on. For a resuming sticky run this is a real SDK
   * session id from a prior run (so the runtime finds its transcript); otherwise
   * it is a freshly minted UUID, started fresh.
   */
  sessionId: string;
  /**
   * `hasStarted` for the session: true RESUMES an existing conversation, false
   * starts fresh. Always false for a non-sticky run and for a sticky task's first
   * fire; true once a sticky task has a prior run to resume.
   */
  hasStarted: boolean;
  /** Set when the run's agent runs on another computer, so its first turn there binds the chat. */
  elsewhere?: true;
  /** The last chat of a sticky task that starts over because its agent moved away from it. */
  leftChat?: string;
}

/** A session of this run's own, with no history behind it. */
function freshSession(place: Pick<RunSession, 'elsewhere'>, leftChat?: string): RunSession {
  return {
    sessionId: randomUUID(),
    hasStarted: false,
    ...place,
    ...(leftChat !== undefined ? { leftChat } : {}),
  };
}

/**
 * Resolve the session a run runs on.
 *
 * A non-sticky run gets a session of its own, started fresh. A sticky task
 * resumes the real SDK id of its most recent run whenever one exists; only its
 * very first fire starts fresh (under a session of its own, with the real id
 * captured afterward for the next fire to resume).
 *
 * ## …unless the runtime changed under it (DOR-1615)
 *
 * A session belongs to ONE runtime, decided by the first authoritative write and
 * never revised (ADR-0255). So a sticky task that now resolves to a different
 * runtime than its previous run used cannot resume it: the id names a transcript
 * in another program's store, and asking a Codex thread to be resumed by Claude
 * Code is not a degraded resume, it is a resume of nothing.
 *
 * The honest answer is a FRESH session — the same answer the task's very first
 * fire gets. Its history does not vanish: the prior runs keep their own session
 * ids and stay clickable. What changes is that "since I last ran" starts over,
 * which is the truth of moving a task to a different agent runtime.
 *
 * **The prior runtime comes off the RUN ROW**, `pulse_runs.resolved_runtime`,
 * which the scheduler stamps on every dispatch. It used to be read from
 * `session_metadata` through the runtime registry — but scheduled runs used to
 * record no binding there, so the answer was `null` for every scheduled run.
 * The rule parsed, tested green against an injected stub, and did nothing in
 * production (DOR-1615 review). Runs record one now (DOR-4027), but rows from
 * before that still have none, so the run row stays the authority.
 *
 * ## …or its agent moved to another computer (W20)
 *
 * A chat never follows its agent, so a sticky task resumes only a chat that ran
 * where its agent runs now. The chat's runtime names its computer when that is
 * not this one (`remote:<computer>:<type>`). A chat left behind either way
 * starts the task over: its run says so, and the new chat keeps the mode set on
 * the old one (`leftChat`).
 *
 * @param lookup - The resume-target lookup (the task store).
 * @param task - The task being dispatched.
 * @param opts.runtimeType - The runtime THIS run resolved to.
 * @param opts.agentPath - The verified agent this run may use, absent for an agent-less run.
 * @returns The session id and whether to resume it.
 * @throws When where the agent runs, or the prior chat's row, can't be read: no run starts.
 */
export function resolveRunSession(
  lookup: RunSessionLookup,
  task: Pick<Task, 'id' | 'sticky' | 'agentId'>,
  opts: { runtimeType: string; agentPath?: string }
): RunSession {
  const computer = task.agentId ? lookup.runSessions.elsewhere.computerOf(task.agentId) : null;
  const place = computer === null ? {} : { elsewhere: true as const };
  if (!task.sticky) return freshSession(place);
  const previous = lookup.latestStickyRun(task.id);
  if (!previous) return freshSession(place);

  // A run predating resolved_runtime may still have a durable binding. Check
  // that below rather than inferring ownership or backfilling old history.
  if (previous.runtime !== null && previous.runtime !== opts.runtimeType) {
    return freshSession(place);
  }
  // History belongs to its recorded owner. Reassignment, removing an agent,
  // and an old unrecorded conversation acquiring an agent all start fresh;
  // otherwise recordRunSession could grant apps to unverified prior history.
  const binding = lookup.getRunSessionBinding(previous.sessionId);
  const there = binding?.runtime ? forwardedRuntimeOf(binding.runtime) : null;
  const ranOn = there?.runtimeType ?? binding?.runtime;
  if (ranOn !== opts.runtimeType || binding?.agentPath !== (opts.agentPath ?? null)) {
    return freshSession(place);
  }
  if ((there?.hostId ?? null) !== computer) return freshSession(place, previous.sessionId);
  return { sessionId: previous.sessionId, hasStarted: true, ...place };
}

/**
 * Why a sticky tick was not run: its own previous run is still going, and a
 * sticky task keeps everything in one session (DOR-1571).
 */
export const STICKY_BUSY_SKIP_REASON =
  'This task resumes one chat every run, and its previous run was still going when this ' +
  'one came round — so it was skipped rather than starting a second turn on the same chat';

/** The machine-readable code a refused account change on a sticky schedule carries. */
export const STICKY_ACCOUNT_LOCKED_CODE = 'STICKY_ACCOUNT_LOCKED';

/** What a person or an agent reads when {@link refuseStickyAccountChange} refuses. */
export const STICKY_ACCOUNT_LOCKED_MESSAGE =
  "This schedule picks up where its last run left off, so it stays on the account it started on. Turn off 'Remember the last run' to change it.";

/**
 * Whether moving a schedule to another Claude account would be a promise no run
 * keeps (DOR-2384): the schedule, as it will stand after the change, is sticky,
 * and its next run would resume a conversation that has already started.
 *
 * A conversation cannot change accounts. Once it exists, its account comes from
 * its transcript on disk and the launch ladder that reads a schedule's
 * `account` never runs for it again, so a new account on such a schedule would
 * be stored and never used.
 *
 * Judged on the schedule AFTER the write: a request that turns sticky ON
 * for a task that has already run is locked too (its next run resumes that
 * run's conversation), one that turns sticky off is not, and one that moves
 * the task to a runtime its last run did not use starts fresh and is not. A
 * schedule that follows its agent's runtime (`runtime: null`) is taken to stay
 * where its last run was, the direction that refuses rather than misleads.
 *
 * @param lookup - The resume-target lookup (the task store).
 * @param taskId - The schedule being changed.
 * @param change - The account it has now, and the account, sticky switch and
 *   runtime it would have after the write. Owner changes are checked at dispatch.
 * @returns True when the change must be refused.
 */
export function stickyAccountLocked(
  lookup: StickySessionLookup,
  taskId: string,
  change: {
    fromAccount: string | null;
    toAccount: string | null;
    sticky: boolean;
    runtime: string | null;
  }
): boolean {
  if (change.toAccount === change.fromAccount || !change.sticky) return false;
  const previous = lookup.latestStickyRun(taskId);
  if (!previous) return false;
  // Keep the account lock conservative when its runtime is unknown. Dispatch
  // separately requires an exact durable runtime and agent before any resume.
  const runtimeType = change.runtime ?? previous.runtime ?? 'claude-code';
  return previous.runtime === null || previous.runtime === runtimeType;
}

/**
 * Refuse an update that moves a started sticky conversation to another Claude
 * account ({@link stickyAccountLocked}), with the sentence the route and the
 * MCP tool both answer.
 *
 * @param lookup - The resume-target lookup (the task store).
 * @param existing - The task as it stands.
 * @param data - The update's `account`, `sticky` and `runtime`, as sent.
 * @returns The refusal to send, or `null` to let the update through.
 */
export function refuseStickyAccountChange(
  lookup: StickySessionLookup,
  existing: Task,
  data: { account?: string | null; sticky?: boolean; runtime?: string | null }
): { code: typeof STICKY_ACCOUNT_LOCKED_CODE; error: string } | null {
  if (data.account === undefined) return null;
  const locked = stickyAccountLocked(lookup, existing.id, {
    fromAccount: existing.account ?? null,
    toAccount: data.account,
    sticky: data.sticky ?? existing.sticky,
    runtime: data.runtime !== undefined ? data.runtime : (existing.runtime ?? null),
  });
  return locked ? { code: STICKY_ACCOUNT_LOCKED_CODE, error: STICKY_ACCOUNT_LOCKED_MESSAGE } : null;
}
