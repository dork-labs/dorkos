/**
 * How one agent's "Made by you" switch reads, shared by the agent's page and
 * the Settings list so the two never disagree.
 *
 * @module features/permissions/lib/owner-made-state
 */
import type { OwnerMadeAgent } from '@dorkos/shared/permissions';
import { OWNER_MADE_DORKBOT, OWNER_MADE_MOVED } from './owner-made-copy';

/** What the switch shows for one agent. */
export interface OwnerMadeSwitchState {
  /** Whether the switch is on. */
  checked: boolean;
  /** DorkBot's switch stays on and can't be turned off. */
  disabled: boolean;
  /** Which unusual state the agent is in, if any. */
  kind: 'dorkbot' | 'moved' | null;
  /** The line that explains that state, or `null`. */
  note: string | null;
}

/**
 * The switch for one agent: DorkBot is on and locked; a marked agent whose
 * folder moved reads off, with a line saying why; every other agent shows
 * whether it counts.
 *
 * @param agent - The agent, from the "Agents you made" list.
 */
export function ownerMadeSwitchState(agent: OwnerMadeAgent): OwnerMadeSwitchState {
  if (!agent.canUnmark && agent.ownerMade) {
    return { checked: true, disabled: true, kind: 'dorkbot', note: OWNER_MADE_DORKBOT };
  }
  if (agent.mark === 'marked' && agent.moved) {
    return { checked: false, disabled: false, kind: 'moved', note: OWNER_MADE_MOVED };
  }
  return { checked: agent.ownerMade, disabled: false, kind: null, note: null };
}

/**
 * The list's order: DorkBot pinned first, then A–Z by name. Sorted by name
 * only, never by state, so a row stays put when its switch flips.
 *
 * @param agents - The agents, in any order.
 */
export function sortOwnerMadeAgents(agents: readonly OwnerMadeAgent[]): OwnerMadeAgent[] {
  return [...agents].sort((a, b) => {
    const aBot = a.origin.kind === 'dorkos' ? 0 : 1;
    const bBot = b.origin.kind === 'dorkos' ? 0 : 1;
    if (aBot !== bBot) return aBot - bBot;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });
}
