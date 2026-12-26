/**
 * The two agent instructions views, built for a person: what every agent is told, and what one
 * agent will be told (spec `context-viewer` phase 3). The mount's capabilities read them
 * (`services/core/runtime-doors/settings/instructions-view-capabilities.ts`, DOR-4978).
 *
 * The person's template carries per-block override counts; an agent never reads those, nor any
 * other agent's preview (Security ruling 8). Read only.
 *
 * @module services/runtimes/context-preview/person-views
 */
import {
  InstructionsRuntimeSchema,
  type InstructionsQuery,
  type InstructionsRuntime,
  type InstructionsView,
} from '@dorkos/shared/agent-instructions-schemas';
import { homeOf, type HomeResolution } from '@dorkos/shared/agent-facts';
import type { AgentRegistryPort } from '@dorkos/shared/agent-runtime';
import type { TurnRulesTools } from '@dorkos/shared/turn-rules';
import { runtimeFacts } from '../agent-facts.js';

/** What the views read, resolved per call. */
export interface PersonViewSources {
  /** The registered folder of an agent, or `undefined` when there is no such agent. */
  agentPath(agentId: string): string | undefined;
  /** The runtime an agent at a folder runs on. */
  runtimeType(agentPath: string): Promise<string>;
  /** The list the space computes for an agent's turns; `undefined` when it could not. */
  tools(home: HomeResolution): Promise<Omit<TurnRulesTools, 'held'> | undefined>;
  /** The agent registry, or `undefined` before boot finishes. */
  meshCore(): AgentRegistryPort | undefined;
}

/** The two views. */
export interface PersonInstructionsViews {
  /** What every agent is told, as a template. */
  readonly template: (query: InstructionsQuery) => Promise<InstructionsView>;
  /** What one agent will be told, or `undefined` when there is no such agent. */
  readonly agent: (
    agentId: string,
    query: InstructionsQuery
  ) => Promise<InstructionsView | undefined>;
}

/**
 * The viewer's runtime for an agent's own runtime, defaulting to Claude Code for one the viewer
 * cannot show.
 *
 * @param type - The agent's runtime type.
 */
function viewerRuntime(type: string): InstructionsRuntime {
  const parsed = InstructionsRuntimeSchema.safeParse(type);
  return parsed.success ? parsed.data : 'claude-code';
}

/**
 * The person's two views, over how to find an agent and its runtime.
 *
 * @param sources - See {@link PersonViewSources}.
 */
export function personInstructionsViews(sources: PersonViewSources): PersonInstructionsViews {
  // Loaded on call: the preview reaches every runtime's builders, which the registry's import
  // graph must not pull in at boot.
  const build = async () => (await import('./preview.js')).buildInstructionsView;
  return {
    template: async ({ runtime, place, level }) =>
      (await build())({ runtime: runtime ?? 'claude-code', place, level, audience: 'person' }),
    agent: async (id, { runtime, place, level }) => {
      const folder = sources.agentPath(id);
      const anchor = folder ? runtimeFacts().home(folder) : undefined;
      const home = anchor && homeOf(anchor);
      if (!folder || !anchor || !home) return undefined;
      const shown = runtime ?? viewerRuntime(await sources.runtimeType(folder));
      return (await build())({
        runtime: shown,
        place,
        level,
        audience: 'person',
        agent: { id, home, cwd: folder, tools: await sources.tools(anchor) },
        meshCore: sources.meshCore() ?? null,
      });
    },
  };
}
