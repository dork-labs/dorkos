/**
 * The run rule: which run a tool call belongs to, or why it belongs to none
 * (spec `computer-side-starts-alone` §5.1, step C10-3).
 *
 * The caller is what the server proved; the context is what the call names,
 * a claim checked against it (security K1). A loopback call's run is the one
 * its turn binding was linked to (C10-2), never a guess (K2). The call is
 * refused, and nothing runs, when:
 *
 * - the context names another agent or chat than the caller's;
 * - it names background work (no loopback runtime can: its bearer ends with
 *   its turn; security M2);
 * - the binding was never linked to a run;
 * - that run records another agent than the caller's, or the context names
 *   another run;
 * - that run is not the chat's live run now, or is still starting (an ended
 *   run's call is refused: it has no registered background work in C10);
 * - somebody asked that run to stop or pause, or the space holds its agent
 *   paused (read from the space's own pause, not the run: Security M1b).
 *
 * An in-process call (Claude Code's in-session server, C11-2b) has no
 * binding: its run is the one the chat's entry names at the call, which startup
 * read off the session layer and handed in as the caller's (the turn running
 * now, or the marker of the one that ended last, C11-3). It is refused, the
 * same way, when the caller names no run at all (after a restart, or before
 * any turn), when the context names another agent, chat or run than the
 * caller's, or, for a call on the main thread, when the chat's live run in the
 * record is not that run (an ended run's marker), records another agent (no
 * agent recorded is an unknown one, as on the loopback), is still starting, or
 * was asked to stop or pause.
 *
 * **The chat's end (C11-3).** Every call, on either transport and from the
 * main thread or a helper, is refused once the run's chat has ended: its room
 * seat is gone, or the space moved it to a new chat (read at the call).
 *
 * **Background work (C11-3).** A helper's call names its run and its helper
 * (`backgroundWorkId`). While the run is the chat's live run, the call is that
 * run's own, decided with every check a main-thread call gets, whether or not
 * the run has registered the helper yet (Security, S4 a). Otherwise it is the
 * run's own only when the run registered that helper, and either the run is the chat's live
 * run (decided as that run's call) or the run has ended and every condition
 * holds: no newer run is live, it is inside the deadline after the run ended
 * (`SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS`, on the port's clock, which the
 * computer cannot move), nobody asked it to stop or pause (before or after it
 * ended: `afterEndStops`), the agent is not
 * paused, a level was frozen when it ended, and the agent's level now still
 * admits that level. Such a call is decided at the frozen level and marks.
 *
 * Every refusal is the one `not_your_run` code, so a refusal says nothing
 * about another run (M4). The plain-words reason beside it is for the log
 * line only and never reaches the caller: answering it would tell the caller
 * which case it was, and the single code would stop hiding that.
 *
 * @module services/tools-port/run-of-call
 */
import type { ToolsPortContext } from '@dorkos/shared/tools-port';
import { mergeTeammateOrigins } from '@dorkos/shared/permission-semantics';
import type { RunRuleView } from '../runs/run-types.js';
import type { FrozenTurnLevel } from '../runs/turn-levels/run-turn-levels.js';
import { backgroundDeadlinePassed } from '../../config/background-deadline.js';
import type { BackgroundCalls, InProcessCaller, RunReads, ToolsPortCaller } from './types.js';

/** A call from an ended run's background work, decided at the level and marks the run ended at. */
interface EndedRunWork {
  /** The registered item the call came from. */
  readonly backgroundWorkId: string;
  /** What the run ended at, plus marks its background work picked up since. */
  readonly frozen: FrozenTurnLevel;
}

/** The run a call belongs to, or why it belongs to none. */
export type RunOfCall =
  | {
      readonly run: RunRuleView;
      /** A helper's call decided as its chat's live run's own (C11-3, Security S4 a). */
      readonly liveRunHelper?: string;
      readonly endedRunWork?: EndedRunWork;
    }
  | { readonly refused: string };

/** Ending statuses a run's background work may still call from. */
const ENDED_STATUSES: ReadonlySet<string> = new Set(['ended', 'settled']);

/**
 * Decide which run a call belongs to.
 *
 * @param reads - The run record's reads.
 * @param ctx - What the call names.
 * @param caller - Who the server proved is calling.
 * @param now - The port's clock, epoch ms.
 */
export async function runOfCall(
  reads: RunReads,
  ctx: ToolsPortContext,
  caller: ToolsPortCaller,
  now: number
): Promise<RunOfCall> {
  if (caller.transport === 'in-process') return runOfInProcessCall(reads, ctx, caller, now);
  // A call from an agent computer is decided by its own rule (`run-of-wire-call.ts`, W12).
  if (caller.transport === 'wire') return { refused: 'a wire call decided by the wrong rule' };
  const claims = caller.principal.claims;
  if (claims.kind !== 'runtime') return { refused: 'not a runtime caller' };
  if (ctx.agentId !== claims.agentId || ctx.sessionId !== claims.canonicalSessionId) {
    return { refused: 'another agent or chat than the caller' };
  }
  if (ctx.backgroundWorkId !== undefined) return { refused: 'background work' };
  const run = reads.runOfBinding(claims.bindingId);
  if (!run) return { refused: 'an unlinked binding' };
  if (chatEnded(reads, run.sessionId, run)) return { refused: 'the run’s chat ended' };
  // A run with no recorded agent is an unknown agent, not another one (see run-bindings.ts).
  if (run.agentId !== null && run.agentId !== claims.agentId) {
    return { refused: 'another agent’s run' };
  }
  if (ctx.runId !== undefined && ctx.runId !== run.id) return { refused: 'another run' };
  const live = reads.liveRunOf(run.sessionId);
  if (live?.id !== run.id || run.status === 'starting' || live.status === 'starting') {
    return { refused: 'a run that is not live' };
  }
  const why = liveRunRefusal(reads, live, claims.agentId);
  return why !== undefined ? { refused: why } : { run: live };
}

/** The run rule for an in-process call: its run is the one its chat's entry names now. */
async function runOfInProcessCall(
  reads: RunReads,
  ctx: ToolsPortContext,
  caller: InProcessCaller,
  now: number
): Promise<RunOfCall> {
  // Startup builds the context and the caller from the same read, so these
  // three checks are consistency checks, not proof: what proves the call is the
  // run record's answer below.
  if (ctx.agentId !== caller.agentId || ctx.sessionId !== caller.sessionId) {
    return { refused: 'another agent or chat than the caller' };
  }
  if (ctx.backgroundWorkId !== caller.backgroundWorkId) return { refused: 'another helper' };
  // No live run and no marker here: a restart, or no turn yet. Never passed on (C11-3).
  if (caller.runId === undefined) return { refused: 'no run in this process' };
  if (ctx.runId !== caller.runId) return { refused: 'another run' };
  // Every call, the main thread's and a helper's: a chat that ended takes no more (C11-3).
  if (caller.backgroundWorkId !== undefined) {
    if (!reads.background) return { refused: 'background work' };
    if (reads.background.chatEnded(caller.sessionId, caller.runId)) {
      return { refused: 'the run’s chat ended' };
    }
    const named = { runId: caller.runId, backgroundWorkId: caller.backgroundWorkId };
    return runOfBackgroundCall(reads, reads.background, caller, named, now);
  }
  const live = reads.liveRunOf(caller.sessionId);
  if (live?.id !== caller.runId || live.status === 'starting') {
    return { refused: 'a run that is not live' };
  }
  if (chatEnded(reads, caller.sessionId, live)) return { refused: 'the run’s chat ended' };
  if (live.agentId !== null && live.agentId !== caller.agentId) {
    return { refused: 'another agent’s run' };
  }
  const why = liveRunRefusal(reads, live, caller.agentId);
  return why !== undefined ? { refused: why } : { run: live };
}

/**
 * Whether a call's run has lost its chat (C11-3), on either transport. With no
 * background reads wired, a run created in a seat cannot be checked, so it is
 * refused; a run with no seat has none to lose.
 */
function chatEnded(reads: RunReads, chatId: string, run: RunRuleView): boolean {
  if (!reads.background) return run.seat !== null;
  return reads.background.chatEnded(chatId, run.id);
}

/**
 * The checks a live run's call passes, on every transport: it is not still
 * starting, nobody asked it to stop, and the space does not hold its agent
 * paused. The last is the space's own read, so a pause refuses the call even
 * when the run carries no stop request (a computer that dropped it; Security M1b).
 *
 * @param reads - The run record's reads.
 * @param live - The chat's live run, as just read.
 * @param agentId - The calling agent.
 */
export function liveRunRefusal(
  reads: Pick<RunReads, 'agentPaused'>,
  live: RunRuleView,
  agentId: string
): string | undefined {
  if (live.status === 'starting') return 'a run that is not live';
  if ((live.endingDetail.stopRequests ?? []).length > 0) return 'a run asked to stop or pause';
  if (reads.agentPaused(agentId)) return 'a paused agent';
  return undefined;
}

/**
 * The run rule for a helper's call (C11-3): the run it names, by its registered
 * item, live or ended inside every condition of §5.1. Shared with the wire's
 * rule (`run-of-wire-call.ts`, W12), whose caller never claims a helper it saw
 * spawn.
 *
 * @param reads - The run record's reads.
 * @param background - The background reads.
 * @param caller - The calling agent and chat, and whether the helper was seen spawning in the run.
 * @param named - The run and the item the call names.
 * @param now - The port's clock, epoch ms.
 */
export async function runOfBackgroundCall(
  reads: RunReads,
  background: BackgroundCalls,
  caller: Pick<InProcessCaller, 'agentId' | 'sessionId' | 'helperSpawnedInRun'>,
  named: { readonly runId: string; readonly backgroundWorkId: string },
  now: number
): Promise<RunOfCall> {
  const run = background.runOfChat(caller.sessionId, named.runId);
  if (!run) return { refused: 'no such run of the chat' };
  if (run.agentId !== null && run.agentId !== caller.agentId) {
    return { refused: 'another agent’s run' };
  }
  // Read per call from the record, never carried from an earlier call's answer.
  const live = reads.liveRunOf(caller.sessionId);
  if (live?.id === run.id) {
    // The chat's live run: a helper's call is that run's own, registered or not (Security
    // chose S4 a: a `task_started` may land after the helper's first call), with every check
    // a main-thread call gets.
    if (live.agentId !== null && live.agentId !== caller.agentId) {
      return { refused: 'another agent’s run' };
    }
    // An older run's helper stays refused for good once a newer run starts (ruling B).
    const owners = background.runsRegistering(caller.sessionId, named.backgroundWorkId);
    if (owners.some((owner) => owner !== live.id)) return { refused: 'an older run’s helper' };
    // One no run registered (a fork, a workflow agent) is this run's only if it was seen
    // spawning inside this run's turn; an older turn's fork is refused, however late it calls.
    if (!owners.includes(live.id) && caller.helperSpawnedInRun !== true) {
      return { refused: 'a helper not seen spawning in this run' };
    }
    const why = liveRunRefusal(reads, live, caller.agentId);
    return why !== undefined
      ? { refused: why }
      : { run: live, liveRunHelper: named.backgroundWorkId };
  }
  // Past its run's turn, only a helper the run registered may call.
  if (!background.registered(run.id, named.backgroundWorkId)) {
    return { refused: 'a helper the run never registered' };
  }
  if (live) return { refused: 'a newer run is live' };
  const before = endedRunRefusal(background, run, caller.agentId, now);
  if (before !== undefined) return { refused: before };
  const frozen = background.frozenLevel(run.id);
  if (!frozen) return { refused: 'a run with no frozen level' };
  if (!(await background.agentLevelAdmits(caller.agentId, frozen.level))) {
    return { refused: 'an agent whose level was lowered' };
  }
  // Read again after the wait: a stop, a pause or a newer run may have landed meanwhile.
  const again = background.runOfChat(caller.sessionId, run.id);
  if (!again || reads.liveRunOf(caller.sessionId)) return { refused: 'a newer run is live' };
  const after = endedRunRefusal(background, again, caller.agentId, now);
  if (after !== undefined) return { refused: after };
  // Nothing runs that cannot be recorded and counted (C11-3, metering).
  if (!background.recordable(run.id)) return { refused: 'a call that could not be recorded' };
  // Decided at the frozen marks AND the chat's marks now, never the frozen ones alone: a mark the
  // chat picked up since the run ended counts. A read that cannot tell refuses (a throw too).
  const marksNow = background.chatMarksNow(caller.sessionId, caller.agentId);
  if (marksNow === undefined) return { refused: 'the chat’s marks could not be read' };
  const marks = unionOfMarks(frozen.marks, marksNow);
  return {
    run,
    endedRunWork: { backgroundWorkId: named.backgroundWorkId, frozen: { ...frozen, marks } },
  };
}

/** Both sets of marks together: the outsider mark if either has it, every teammate origin once. */
function unionOfMarks(a: FrozenTurnLevel['marks'], b: FrozenTurnLevel['marks']) {
  const teammate = mergeTeammateOrigins(a.teammate, b.teammate);
  return {
    ...(a.outsider || b.outsider ? { outsider: true as const } : {}),
    ...(teammate !== undefined ? { teammate } : {}),
  };
}

/** Why an ended run's helper may not call now, read from the run as just read; none when it may. */
function endedRunRefusal(
  background: BackgroundCalls,
  run: RunRuleView,
  agentId: string,
  now: number
): string | undefined {
  if (!ENDED_STATUSES.has(run.status) || run.endedAt === null) return 'a run that is not live';
  if (backgroundDeadlinePassed(Date.parse(run.endedAt), now)) {
    return 'past the deadline after its run ended';
  }
  const { stopRequests = [], afterEndStops = [] } = run.endingDetail;
  if (stopRequests.length > 0 || afterEndStops.length > 0) return 'a run asked to stop or pause';
  if (background.agentPaused(agentId)) return 'a paused agent';
  return undefined;
}
