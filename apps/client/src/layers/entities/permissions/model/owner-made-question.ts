/**
 * Who the one-time "Which of these agents did you make?" question lists, and
 * whether it is open: one answer, so the Inbox's count and the card agree.
 *
 * @module entities/permissions/model/owner-made-question
 */
import type { OwnerMadeAgent, OwnerMadeListResponse } from '@dorkos/shared/permissions';

/**
 * An agent nobody has decided about: it does not count, and it has no mark, or
 * its mark stopped counting because its folder moved.
 *
 * @param agent - One agent from the "Agents you made" list.
 */
export function isOwnerMadeUndecided(agent: OwnerMadeAgent): boolean {
  return !agent.ownerMade && (agent.mark === null || (agent.mark === 'marked' && agent.moved));
}

/**
 * True while the server says to ask and at least one agent is undecided. When
 * nothing is undecided there is no card and nothing in the Inbox.
 *
 * @param list - The "Agents you made" list, if read.
 */
export function isOwnerMadeQuestionOpen(list: OwnerMadeListResponse | undefined): boolean {
  return Boolean(list?.askPerson) && (list?.agents.some(isOwnerMadeUndecided) ?? false);
}

/**
 * The marked agents that moved and that the person hasn't left as they are
 * since: one Inbox notice says so, whether the one-time question was answered
 * or not. Never an agent nobody marked, or one a person unmarked.
 *
 * @param list - The "Agents you made" list, if read.
 */
export function ownerMadeMovedAgents(list: OwnerMadeListResponse | undefined): OwnerMadeAgent[] {
  return list?.agents.filter((agent) => agent.movedNotice) ?? [];
}
