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
 * @module services/tools-port
 */
import {
  ToolsPortContextSchema,
  toolsPortRefusal,
  type ToolsPort,
} from '@dorkos/shared/tools-port';
import { logger } from '../../lib/logger.js';
import { createToolLister, type LeftOutTools } from './list.js';
import { boundMessage, outcomeOf } from './outcome.js';
import { runOfCall, type RunOfCall } from './run-of-call.js';
import { ToolCallNotYours, type LoopbackCaller, type RunReads, type ToolSource } from './types.js';

export type { LeftOutTools } from './list.js';
export { CUT_MARK, MESSAGE_MAX } from './outcome.js';
export type { LoopbackCaller, RunReads, SourceTool, ToolSource } from './types.js';
export { ToolCallNotYours } from './types.js';

/** What startup hands the port. */
export interface ToolsPortDeps {
  /** The registry's in-session tools. */
  readonly source: ToolSource;
  /** The run record's reads. */
  readonly runs: RunReads;
  /** Hears, once per tool, the tools a list left out. */
  readonly tellLeftOut: (left: LeftOutTools) => void;
}

/**
 * Compose the port.
 *
 * @param deps - The tools, the run reads and who hears about tools left out.
 */
export function createToolsPort(deps: ToolsPortDeps): ToolsPort<LoopbackCaller> {
  const list = createToolLister(deps.source, deps.tellLeftOut);
  return {
    async list(_ctx, caller) {
      return list(caller);
    },
    async call(ctx, caller, tool, input, signal) {
      let decided: RunOfCall;
      try {
        if (!list(caller).some((listed) => listed.name === tool)) {
          return toolsPortRefusal('tool_not_found');
        }
        const parsed = ToolsPortContextSchema.safeParse(ctx);
        decided = parsed.success
          ? runOfCall(deps.runs, parsed.data, caller)
          : { refused: 'a malformed context' };
      } catch (error) {
        // A read that failed before anything was decided runs nothing.
        logger.error('[tools-port] a call could not be decided', {
          tool,
          error: error instanceof Error ? error.message : String(error),
        });
        return toolsPortRefusal('tools_unavailable');
      }
      if ('refused' in decided) {
        const claims = caller.principal.claims;
        logger.warn('[tools-port] a call was refused', {
          ...(claims.kind === 'runtime' ? { bindingId: claims.bindingId } : {}),
          tool,
          why: decided.refused,
        });
        return toolsPortRefusal('not_your_run');
      }
      try {
        return outcomeOf(await deps.source.invoke(tool, input, caller, signal));
      } catch (error) {
        if (error instanceof ToolCallNotYours) {
          const claims = caller.principal.claims;
          logger.warn('[tools-port] a call was refused', {
            ...(claims.kind === 'runtime' ? { bindingId: claims.bindingId } : {}),
            tool,
            why: error.message,
          });
          return toolsPortRefusal('not_your_run');
        }
        const text = error instanceof Error ? error.message : String(error);
        return { ok: false, code: 'tool_error', message: boundMessage(text) };
      }
    },
  };
}

/** The port when nothing is wired: no tools, and every call refused. */
export const unwiredToolsPort: ToolsPort<unknown> = {
  list: async () => [],
  call: async () => toolsPortRefusal('tools_unavailable'),
};
