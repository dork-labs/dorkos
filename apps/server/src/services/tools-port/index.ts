/**
 * The tools port: the one door to DorkOS tools for an agent's turn (spec
 * `computer-side-starts-alone` §5.1, step C10-3).
 *
 * Space side. It lists through the registry's in-session projection and calls
 * through `registry.invoke`, both handed in as a {@link ToolSource}, so the
 * gate, tier, area, audit and invoke order are the registry's, unchanged. What
 * the port adds is the run rule ({@link runOfCall}), the list's limits
 * ({@link createToolLister}) and plain answers ({@link outcomeOf}). It imports
 * no other domain's code: startup composes it.
 *
 * A call to a tool the caller cannot see is `tool_not_found`; a call that
 * belongs to no run of the caller's is `not_your_run`, logged with only the
 * binding, the tool and why. Unwired ({@link unwiredToolsPort}), every list is
 * empty and every call is `tools_unavailable`; nothing falls back to a direct
 * call. The port never throws for a call: a tool that throws is a failed
 * outcome, and a read that fails before the call is decided is
 * `tools_unavailable`, with nothing run.
 *
 * Claude Code's in-session server calls through {@link ServerToolsPort.callInProcess}
 * (C11-2b): the same visibility check, run rule and registry call as
 * {@link ToolsPort.call}, decided by one function both share, answering the
 * tool's own MCP result unchanged instead of a plain outcome.
 *
 * @module services/tools-port
 */
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  TOOLS_PORT_REFUSALS,
  ToolsPortContextSchema,
  toolsPortMayReach,
  toolsPortRefusal,
  type ToolsPort,
  type ToolsPortContext,
  type ToolsPortOutcome,
  type ToolsPortRefusalCode,
} from '@dorkos/shared/tools-port';
import { logger } from '../../lib/logger.js';
import { createToolLister, type LeftOutTools, type ToolLister } from './list.js';
import { boundMessage, innerOutcomeOf, outcomeOf } from './outcome.js';
import { runOfCall, type RunOfCall } from './run-of-call.js';
import { runOfWireCall } from './run-of-wire-call.js';
import {
  SUB_CALL_TOOLS,
  mintCallId,
  noCallScope,
  type ToolCallScope,
  type ToolSubCall,
} from './sub-call.js';
import {
  ToolCallNotYours,
  type BackgroundCallDone,
  type InProcessCaller,
  type RunReads,
  type ToolSource,
  type ToolsPortCaller,
} from './types.js';

export type {
  BackgroundCalls,
  InProcessCaller,
  LoopbackCaller,
  SourceTool,
  ToolSource,
  RunReads,
  WireCaller,
} from './types.js';
export { ToolCallNotYours } from './types.js';
export { runOfWireCall } from './run-of-wire-call.js';
export { SUB_CALL_TOOLS, type SourceCallDoor } from './sub-call.js';

/** What startup hands the port. */
export interface ToolsPortDeps {
  /** The registry's in-session tools. */
  readonly source: ToolSource;
  /** The run record's reads. */
  readonly runs: RunReads;
  /** Hears, once per tool, the tools a list left out. */
  readonly tellLeftOut: (left: LeftOutTools) => void;
  /**
   * The space side's clock, epoch ms, which a background call's deadline is
   * read on (C11-3); the computer's reports cannot move it. Tests pass their own.
   */
  readonly now?: () => number;
  /**
   * Runs each call in its audit scope, under an id minted before it runs, so an
   * inner call's rows name the outer call (§5.11). Absent, a call simply runs.
   */
  readonly callScope?: ToolCallScope;
}

/** The port as the server holds it: both callers, and the in-process door. */
export interface ServerToolsPort extends ToolsPort<ToolsPortCaller> {
  /**
   * Call one tool for Claude Code's in-session server, decided exactly as
   * {@link ToolsPort.call} decides, and answer the tool's MCP result as the
   * registry gave it: no cut message, no reshaped outcome. A refusal of the
   * port's own is an error result whose text is `{ code, error }`, the shape
   * every registry error has. A tool that throws throws here too, as it did
   * when the server called the registry directly.
   *
   * @param ctx - The agent, the chat and the run, as the caller read them.
   * @param caller - Who is calling, built from the live session.
   * @param tool - The tool's listed name.
   * @param input - The arguments, as the SDK checked them.
   * @param signal - The SDK's per-call signal, when it sends one.
   */
  callInProcess(
    ctx: ToolsPortContext,
    caller: InProcessCaller,
    tool: string,
    input: unknown,
    signal: AbortSignal | undefined
  ): Promise<CallToolResult>;
}

/** What one call came to before any answer is shaped: refused, or the tool's result. */
type Attempt = { readonly refused: ToolsPortRefusalCode } | { readonly result: CallToolResult };

/**
 * Log a refused call with the binding (on the loopback) or the chat and run (in
 * process), the tool and why. Log only: the caller hears the one code.
 */
function logRefusal(caller: ToolsPortCaller, tool: string, why: string): void {
  let who: Record<string, string> = {};
  if (caller.transport === 'in-process')
    who = {
      transport: 'in-process',
      sessionId: caller.sessionId,
      ...(caller.runId !== undefined ? { runId: caller.runId } : {}),
      ...(caller.backgroundWorkId !== undefined ? { helper: caller.backgroundWorkId } : {}),
    };
  else if (caller.transport === 'wire') who = { transport: 'wire', hostId: caller.proof.hostId };
  else if (caller.principal.claims.kind === 'runtime')
    who = { bindingId: caller.principal.claims.bindingId };
  logger.warn('[tools-port] a call was refused', { ...who, tool, why });
}

/** A port refusal as the error result an in-process caller reads. */
function refusalResult(code: ToolsPortRefusalCode): CallToolResult {
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ code, error: TOOLS_PORT_REFUSALS[code] }) }],
  };
}

/**
 * Compose the port.
 *
 * @param deps - The tools, the run reads and who hears about tools left out.
 */
export function createToolsPort(deps: ToolsPortDeps): ServerToolsPort {
  const list: ToolLister = createToolLister(deps.source, deps.tellLeftOut);
  const now = deps.now ?? Date.now;
  const scope = deps.callScope ?? noCallScope;

  /** Whether the caller may call a tool by this name: a hidden one reads like a missing one. */
  function visible(caller: ToolsPortCaller, tool: string): boolean {
    if (caller.transport === 'in-process') {
      // By name alone: the in-process caller's list is the SDK's, built once per query.
      return !caller.runtimeHiddenToolNames.has(tool) && deps.source.has(tool, caller);
    }
    return list(caller).some((listed) => listed.name === tool);
  }

  /**
   * Whether an inner call may reach this tool: only one on the fixed list
   * (§5.11), never one the caller's runtime is not shown, and never from an
   * agent computer: the browser seat's tools run on the home until W15.
   */
  function reachableInside(caller: ToolsPortCaller, tool: string): boolean {
    if (!SUB_CALL_TOOLS.includes(tool) || caller.transport === 'wire') return false;
    return !caller.runtimeHiddenToolNames.has(tool);
  }

  /** Whether the tool listed under this name may reach this inner tool (§5.11). */
  function mayReachFrom(outerName: string, inner: string): boolean {
    const outer = deps.source.capabilityIdOf(outerName);
    return outer !== undefined && toolsPortMayReach(outer, inner);
  }

  /**
   * Decide a call and, when it is the caller's, run it. A tool's own throw goes on up.
   * An inner call names the outer call's id (`subCallOf`) and is decided afresh.
   */
  async function attempt(
    ctx: ToolsPortContext,
    caller: ToolsPortCaller,
    tool: string,
    input: unknown,
    signal: AbortSignal | undefined,
    subCallOf?: string
  ): Promise<Attempt> {
    let decided: RunOfCall;
    try {
      const reachable =
        subCallOf === undefined ? visible(caller, tool) : reachableInside(caller, tool);
      if (!reachable) return { refused: 'tool_not_found' };
      const parsed = ToolsPortContextSchema.safeParse(ctx);
      decided = parsed.success
        ? caller.transport === 'wire'
          ? await runOfWireCall(deps.runs, parsed.data, caller, now())
          : await runOfCall(deps.runs, parsed.data, caller, now())
        : { refused: 'a malformed context' };
    } catch (error) {
      // A read that failed before anything was decided runs nothing.
      logger.error('[tools-port] a call could not be decided', {
        tool,
        error: error instanceof Error ? error.message : String(error),
      });
      return { refused: 'tools_unavailable' };
    }
    if ('refused' in decided) {
      logRefusal(caller, tool, decided.refused);
      return { refused: 'not_your_run' };
    }
    const work = decided.endedRunWork;
    const helper = work?.backgroundWorkId ?? decided.liveRunHelper;
    const runId = decided.run.id;
    /** Record a helper's call as its run's (C11-3): background work, or a live run's helper. */
    const recorded = (outcome: BackgroundCallDone['outcome']) => {
      if (helper === undefined || caller.transport !== 'in-process') return;
      deps.runs.background?.called({
        runId,
        backgroundWorkId: helper,
        agentId: caller.agentId,
        tool,
        outcome,
        ...(work ? { marks: work.frozen.marks } : { live: true as const }),
      });
    };
    // The id is minted before the call runs, so its inner calls can name it.
    const callId = mintCallId();
    // The door carries nothing of its own: the inner call is decided on this call's context and
    // caller, so its run, marks and ceiling come from the home's record, never from its arguments.
    // Depth is one (Security, §5.11): an inner call's door refuses every call. The door is pinned
    // to this tool: it reaches only the inner tools the shared map names for it, anything else
    // reads as missing.
    const subCall: ToolSubCall = (inner, innerInput) =>
      subCallOf === undefined && mayReachFrom(tool, inner)
        ? plainCall(ctx, caller, inner, innerInput, signal, callId)
        : Promise.resolve(toolsPortRefusal('tool_not_found'));
    // An agent computer's call gets no door (Security, §5.11): until W15 the browser seat's tools
    // run on the home only, so nothing reached over the wire makes an inner call.
    const door =
      caller.transport === 'wire'
        ? undefined
        : { subCall, ...(subCallOf !== undefined ? { subCallOf } : {}) };
    try {
      const result = await scope(
        { callId, ...(subCallOf !== undefined ? { subCallOf } : {}) },
        () => deps.source.invoke(tool, input, caller, signal, work?.frozen, door)
      );
      recorded(result.isError === true ? 'failed' : 'ok');
      return { result };
    } catch (error) {
      if (!(error instanceof ToolCallNotYours)) {
        recorded('failed');
        throw error;
      }
      logRefusal(caller, tool, error.message);
      return { refused: 'not_your_run' };
    }
  }

  /** A call answered as a plain outcome, never a throw: `call`'s and an inner call's. */
  async function plainCall(
    ctx: ToolsPortContext,
    caller: ToolsPortCaller,
    tool: string,
    input: unknown,
    signal: AbortSignal | undefined,
    subCallOf?: string
  ): Promise<ToolsPortOutcome> {
    try {
      const done = await attempt(ctx, caller, tool, input, signal, subCallOf);
      if ('refused' in done) return toolsPortRefusal(done.refused);
      // An inner call stays in this process, so its answer is not cut to the wire's bound.
      return subCallOf === undefined ? outcomeOf(done.result) : innerOutcomeOf(done.result);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      return { ok: false, code: 'tool_error', message: boundMessage(text) };
    }
  }

  return {
    async list(_ctx, caller) {
      return list(caller);
    },
    async call(ctx, caller, tool, input, signal) {
      return plainCall(ctx, caller, tool, input, signal);
    },
    async callInProcess(ctx, caller, tool, input, signal) {
      const done = await attempt(ctx, caller, tool, input, signal);
      return 'refused' in done ? refusalResult(done.refused) : done.result;
    },
  };
}

/**
 * The port when nothing is wired: no tools, and every call refused.
 *
 * @internal Exported for testing.
 */
export const unwiredToolsPort: ToolsPort<unknown> = {
  list: async () => [],
  call: async () => toolsPortRefusal('tools_unavailable'),
};
