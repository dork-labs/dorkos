/**
 * The tools an agent sees through the port, inside the list's limits (spec
 * `computer-side-starts-alone` §5.1 and §11 question 2, step C10-3, proof D8).
 *
 * The list is the registry's in-session list in registry order, minus the
 * caller's hidden tools. Every tool must have a name the wire can carry and an
 * input schema of at most 16 KiB; one that does not is left out. A
 * description is kept whole whatever its length: one of DorkOS's own
 * (`control_ui`) is past the wire's 4,000-character cap, and the loopback
 * listener shows it whole today, so cutting it would change what the agent
 * reads. A sender on the wire (W12) holds descriptions to its own cap. Past 256 tools the list is cut
 * from the end; the registry keeps mini apps' tools after DorkOS's own, each
 * mini app's after the one installed before it, so the newest mini app's tools
 * go first. Whatever is left out is told once (the caller of
 * {@link createToolLister} decides how the person hears it), never again for
 * the same tool.
 *
 * @module services/tools-port/list
 */
import { AGENT_COMPUTER_MAX_TOOLS } from '@dorkos/shared/session-relay-agent-computer';
import { ToolsPortToolSchema, type ToolsPortTool } from '@dorkos/shared/tools-port';
import { z } from 'zod';
import type { LoopbackCaller, ToolSource } from './types.js';

/** A list entry here: the wire's, with the description kept whole (see above). */
const ListedToolSchema = ToolsPortToolSchema.extend({ description: z.string() });

/** The tools left out of a list, and why. */
export interface LeftOutTools {
  /** Too large or malformed for `tools.list`. */
  readonly unfit: readonly string[];
  /** Past the 256-tool cap. */
  readonly pastCap: readonly string[];
}

/** Builds lists, and tells about tools left out once each. */
export type ToolLister = (caller: LoopbackCaller) => readonly ToolsPortTool[];

/**
 * Make a lister over the registry's tools.
 *
 * @param source - The registry's in-session tools.
 * @param tellLeftOut - Hears the tools a list left out that it has not heard
 *   of before; called only when there is at least one.
 */
export function createToolLister(
  source: ToolSource,
  tellLeftOut: (left: LeftOutTools) => void
): ToolLister {
  const told = new Set<string>();
  return (caller) => {
    const fit: ToolsPortTool[] = [];
    const unfit: string[] = [];
    for (const tool of source.tools()) {
      if (caller.hiddenToolNames.has(tool.name)) continue;
      const listed = ListedToolSchema.safeParse({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        exposure: { annotations: tool.annotations },
      });
      if (listed.success) fit.push(listed.data);
      else unfit.push(tool.name);
    }
    const listed = fit.slice(0, AGENT_COMPUTER_MAX_TOOLS);
    const pastCap = fit.slice(AGENT_COMPUTER_MAX_TOOLS).map((tool) => tool.name);
    const fresh = (names: string[]) => names.filter((name) => !told.has(name));
    const left = { unfit: fresh(unfit), pastCap: fresh(pastCap) };
    if (left.unfit.length + left.pastCap.length > 0) {
      for (const name of [...left.unfit, ...left.pastCap]) told.add(name);
      tellLeftOut(left);
    }
    return listed;
  };
}
