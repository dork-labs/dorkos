/**
 * What the core tools reach in other domains, handed in through
 * `AgentToolDeps.coreReach` rather than imported (spec
 * `computer-side-starts-alone` §5.1, C9b), as the tasks tools' reach is.
 *
 * Imported, these two would have added a pair to the services import boundary
 * and raised another; handed in, `core/operator/agent-tools/` imports no other
 * domain by value. Boot fills it (`startup/agent-tool-reach/core-tool-reach.ts`),
 * and a tool that needs it with nothing wired refuses: unwired is a refusal,
 * never a call that answers from nothing.
 *
 * Types only: every field is the helper's own signature.
 *
 * @module services/core/operator/agent-tools/core-tool-reach
 */
import type { AgentToolDeps } from '../../agent-tool-kit/agent-tool-kit.js';
import type { resolveAgentHome } from '../../agent-identity/agent-home.js';
import type { countBackgroundWorkIn } from '../../../session/running-chats/background-work.js';

/** The helpers the core tools call in other domains. */
export interface CoreToolReach {
  /** The agent home a folder resolves to (`core/agent-identity`). */
  resolveAgentHome: typeof resolveAgentHome;
  /**
   * How many chats in a folder still have background work running. Async: the
   * module behind it reaches the runtime registry, so boot loads it on first call.
   */
  countBackgroundWorkIn: (folder: string) => Promise<ReturnType<typeof countBackgroundWorkIn>>;
}

/**
 * The reach the core tools were handed.
 *
 * @param deps - The tool dependencies.
 * @throws When nothing is wired, so the tool answers with a refusal.
 */
export function coreReachOf(deps: Pick<AgentToolDeps, 'coreReach'>): CoreToolReach {
  if (!deps.coreReach) throw new Error('The core tools have nothing wired to reach.');
  return deps.coreReach;
}
