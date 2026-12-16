/**
 * An agent's convention switches, whole, for a page that changes one of them.
 *
 * `PATCH /api/agents/current` takes `conventions` as one object, so a page that
 * flips one switch sends every other one as it was. An agent with no
 * `conventions` yet gets the schema's defaults, so a first change never turns
 * the other files off.
 *
 * @module features/profile/lib/agent-conventions
 */
import type { AgentManifest, Conventions } from '@dorkos/shared/mesh-schemas';

/** What `ConventionsSchema` fills in when a manifest says nothing. */
const DEFAULT_CONVENTIONS: Conventions = {
  soul: true,
  nope: true,
  memory: true,
  dorkosKnowledge: true,
};

/**
 * The agent's conventions, or the defaults when it has none.
 *
 * @param agent - The manifest the page read.
 */
export function conventionsOf(agent: Pick<AgentManifest, 'conventions'>): Conventions {
  return agent.conventions ?? DEFAULT_CONVENTIONS;
}
