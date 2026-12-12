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
 * - it names background work (no loopback runtime can; C11 opens that branch
 *   with its own plan read, security M2);
 * - the binding was never linked to a run;
 * - that run records another agent than the caller's, or the context names
 *   another run;
 * - that run is not the chat's live run now, or is still starting (an ended
 *   run's call is refused: it has no registered background work in C10);
 * - somebody asked that run to stop or pause.
 *
 * An in-process call (Claude Code's in-session server, C11-2b) has no
 * binding: its run is the one the chat's entry names at the call, which startup
 * read off the session layer and handed in as the caller's (the turn running
 * now, or the marker of the one that ended last, C11-3). It is refused, the
 * same way, when the caller names no run at all (after a restart, or before
 * any turn), when the context names another agent, chat or run than the
 * caller's, names background work, or when the chat's live run in the record
 * is not that run (an ended run's marker), records another agent (no agent
 * recorded is an unknown one, as on the loopback), is still starting, or was
 * asked to stop or pause.
 *
 * Every refusal is the one `not_your_run` code, so a refusal says nothing
 * about another run (M4). The plain-words reason beside it is for the log
 * line only and never reaches the caller: answering it would tell the caller
 * which case it was, and the single code would stop hiding that.
 *
 * @module services/tools-port/run-of-call
 */
import type { ToolsPortContext } from '@dorkos/shared/tools-port';
import type { RunRuleView } from '../runs/run-types.js';
import type { InProcessCaller, RunReads, ToolsPortCaller } from './types.js';

/** The run a call belongs to, or why it belongs to none. */
export type RunOfCall = { readonly run: RunRuleView } | { readonly refused: string };

/**
 * Decide which run a call belongs to.
 *
 * @param reads - The run record's reads.
 * @param ctx - What the call names.
 * @param caller - Who the server proved is calling.
 */
export function runOfCall(
  reads: RunReads,
  ctx: ToolsPortContext,
  caller: ToolsPortCaller
): RunOfCall {
  if (caller.transport === 'in-process') return runOfInProcessCall(reads, ctx, caller);
  const claims = caller.principal.claims;
  if (claims.kind !== 'runtime') return { refused: 'not a runtime caller' };
  if (ctx.agentId !== claims.agentId || ctx.sessionId !== claims.canonicalSessionId) {
    return { refused: 'another agent or chat than the caller' };
  }
  if (ctx.backgroundWorkId !== undefined) return { refused: 'background work' };
  const run = reads.runOfBinding(claims.bindingId);
  if (!run) return { refused: 'an unlinked binding' };
  // A run with no recorded agent is an unknown agent, not another one (see run-bindings.ts).
  if (run.agentId !== null && run.agentId !== claims.agentId) {
    return { refused: 'another agent’s run' };
  }
  if (ctx.runId !== undefined && ctx.runId !== run.id) return { refused: 'another run' };
  const live = reads.liveRunOf(run.sessionId);
  if (live?.id !== run.id || run.status === 'starting' || live.status === 'starting') {
    return { refused: 'a run that is not live' };
  }
  if ((live.endingDetail.stopRequests ?? []).length > 0) {
    return { refused: 'a run asked to stop or pause' };
  }
  return { run: live };
}

/** The run rule for an in-process call: its run is the one its chat's turn is running now. */
function runOfInProcessCall(
  reads: RunReads,
  ctx: ToolsPortContext,
  caller: InProcessCaller
): RunOfCall {
  // Startup builds the context and the caller from the same read, so these
  // three checks are consistency checks, not proof: what proves the call is the
  // run record's answer below.
  if (ctx.agentId !== caller.agentId || ctx.sessionId !== caller.sessionId) {
    return { refused: 'another agent or chat than the caller' };
  }
  if (ctx.backgroundWorkId !== undefined) return { refused: 'background work' };
  // No live run and no marker here: a restart, or no turn yet. Never passed on (C11-3).
  if (caller.runId === undefined) return { refused: 'no run in this process' };
  if (ctx.runId !== caller.runId) return { refused: 'another run' };
  const live = reads.liveRunOf(caller.sessionId);
  if (live?.id !== caller.runId || live.status === 'starting') {
    return { refused: 'a run that is not live' };
  }
  if (live.agentId !== null && live.agentId !== caller.agentId) {
    return { refused: 'another agent’s run' };
  }
  if ((live.endingDetail.stopRequests ?? []).length > 0) {
    return { refused: 'a run asked to stop or pause' };
  }
  return { run: live };
}
