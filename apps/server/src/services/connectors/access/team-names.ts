/**
 * The names of the Linear teams this computer has listed for its owner, so a team known only by its
 * id can be shown by name. In memory: a restart forgets them, and the next listing fills them in.
 *
 * @module services/connectors/access/team-names
 */
import type { ConnectorAllowanceTeam } from '@dorkos/shared/connector-agent-allowance-schemas';

/** The most accounts kept; the one listed longest ago goes first. */
const MAX_ACCOUNTS = 50;

const names = new Map<string, ReadonlyMap<string, string>>();

/**
 * Keep the team names an account's listing answered with, in place of the last ones.
 *
 * @param connectionId - The account.
 * @param teams - Its teams.
 */
export function noteTeamNames(
  connectionId: string,
  teams: readonly ConnectorAllowanceTeam[]
): void {
  names.delete(connectionId);
  names.set(connectionId, new Map(teams.map((team) => [team.id.toLowerCase(), team.name])));
  const oldest = names.keys().next();
  if (names.size > MAX_ACCOUNTS && !oldest.done) names.delete(oldest.value);
}

/**
 * A team's name, or `undefined` when no listing has named it since the server started.
 *
 * @param connectionId - The account.
 * @param teamId - The team.
 */
export function teamNameFor(connectionId: string, teamId: string): string | undefined {
  return names.get(connectionId)?.get(teamId.toLowerCase());
}
