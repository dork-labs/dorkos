/**
 * Every sentence the "Agents you made" surfaces show (spec `fewer-asks` §7.3,
 * designer's final copy), in one place so copy changes land here and nowhere else.
 *
 * @module features/permissions/lib/owner-made-copy
 */
import type { OwnerMadeOrigin } from '@dorkos/shared/permissions';

/** The switch's label on an agent's page. */
export const OWNER_MADE_LABEL = 'Made by you';

/** What marking an agent changes, on its page. */
export const OWNER_MADE_EFFECT =
  'Uses your Outside text and trusted sources choices instead of asking.';

/** A marked agent whose folder moved, so its mark no longer counts. */
export const OWNER_MADE_MOVED = 'Its folder moved, so it asks first again. Turn on if you made it.';

/** DorkBot, which always counts. */
export const OWNER_MADE_DORKBOT = 'DorkBot is part of DorkOS, so it always counts.';

/** The Settings section's heading. */
export const OWNER_MADE_SECTION_TITLE = 'Agents you made';

/** The Settings section's description. */
export const OWNER_MADE_SECTION_DESCRIPTION =
  'These use your Outside text and trusted sources choices. Others ask first.';

/** The filter's placeholder and accessible name, shown once the list is long. */
export const OWNER_MADE_FILTER_LABEL = 'Filter agents';

/** What the filter says when nothing matches. */
export const OWNER_MADE_NO_MATCH = 'No agents match.';

/** The one-time question's title. */
export const OWNER_MADE_PROMPT_TITLE = 'Which of these agents did you make?';

/** The one-time question's body. */
export const OWNER_MADE_PROMPT_BODY =
  'Agents you made use your Outside text and trusted sources choices. Others ask first.';

/** The one-time question's primary button. */
export const OWNER_MADE_PROMPT_SAVE = 'Save';

/** The one-time question's secondary button. */
export const OWNER_MADE_PROMPT_SKIP = 'Skip';

/** Where the answer can be changed later. */
export const OWNER_MADE_PROMPT_FOOTER = 'Change this anytime in Settings › Permissions.';

/** The Needs you row's button that opens the question. */
export const OWNER_MADE_PROMPT_OPEN = 'Choose';

/** The chip when the server couldn't check whether a package installed the agent. */
export const OWNER_MADE_ORIGIN_UNKNOWN = 'Origin unknown';

/** That chip's tooltip and accessible name. */
export const OWNER_MADE_ORIGIN_UNKNOWN_DETAIL = 'DorkOS couldn’t check where this agent came from.';

/** The second chip on an undecided agent whose marked folder moved. */
export const OWNER_MADE_FOLDER_MOVED = 'Folder moved';

/** That chip's tooltip and accessible name. */
export const OWNER_MADE_FOLDER_MOVED_DETAIL =
  'Its folder moved, so it asks first until you tick it.';

/** The longest package name a chip shows before it truncates. */
export const OWNER_MADE_PACKAGE_CHARS = 24;

/**
 * The second line on an agent's page when it made other agents.
 *
 * @param count - How many agents it made; above zero.
 */
export function ownerMadeAlsoCovers(count: number): string {
  return count === 1
    ? 'Also covers the 1 agent it made.'
    : `Also covers the ${count} agents it made.`;
}

/**
 * The one muted line folding the agents that already count under the question.
 * Empty when none do.
 *
 * @param dorkBot - Whether DorkBot counts.
 * @param others - How many other agents count.
 */
export function ownerMadeAlreadyCount(dorkBot: boolean, others: number): string {
  if (dorkBot) {
    if (others === 0) return 'DorkBot already counts.';
    return others === 1
      ? 'DorkBot and 1 other agent already count.'
      : `DorkBot and ${others} other agents already count.`;
  }
  if (others === 0) return '';
  return others === 1 ? '1 agent already counts.' : `${others} agents already count.`;
}

/**
 * Where an agent came from, as its chip says it: "Made in DorkOS", "From
 * package: <name>", "Added from a folder", "Built in", or "Origin unknown"
 * when the server's package lookup failed.
 *
 * @param origin - The agent's origin, as the server recorded it.
 * @param short - Truncate a package name at {@link OWNER_MADE_PACKAGE_CHARS}.
 */
export function ownerMadeOriginLabel(origin: OwnerMadeOrigin, short = false): string {
  switch (origin.kind) {
    case 'made-here':
      return 'Made in DorkOS';
    case 'package': {
      const name = origin.packageName ?? '';
      if (!name) return 'From a package';
      const shown =
        short && name.length > OWNER_MADE_PACKAGE_CHARS
          ? `${name.slice(0, OWNER_MADE_PACKAGE_CHARS - 1)}…`
          : name;
      return `From package: ${shown}`;
    }
    case 'folder':
      return 'Added from a folder';
    case 'dorkos':
      return 'Built in';
    case 'unknown':
      return OWNER_MADE_ORIGIN_UNKNOWN;
  }
}
