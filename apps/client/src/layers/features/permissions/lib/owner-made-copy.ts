/**
 * Every sentence the "Agents you made" surfaces show (spec `fewer-asks` §7.3,
 * designer's final copy), in one place so copy changes land here and nowhere else.
 *
 * @module features/permissions/lib/owner-made-copy
 */
import type { OwnerMadeOrigin } from '@dorkos/shared/permissions';
import { shortenHomePath } from '@/layers/shared/lib';

/** The switch's label on an agent's page. */
export const OWNER_MADE_LABEL = 'Made by you';

/** What marking an agent changes, on its page. */
export const OWNER_MADE_EFFECT =
  'Uses your Outside text and trusted sources choices instead of asking.';

/** A marked agent whose folder moved, so its mark no longer counts. */
export const OWNER_MADE_MOVED =
  'Its folder moved, so your mark stopped counting. Turn on if you made it.';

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
const OWNER_MADE_ORIGIN_UNKNOWN = 'Origin unknown';

/** That chip's tooltip and accessible name. */
export const OWNER_MADE_ORIGIN_UNKNOWN_DETAIL = 'DorkOS couldn’t check where this agent came from.';

/** The second chip on an undecided agent whose marked folder moved. */
export const OWNER_MADE_FOLDER_MOVED = 'Folder moved';

/** That chip's tooltip and accessible name. */
export const OWNER_MADE_FOLDER_MOVED_DETAIL =
  'Its folder moved, so your mark stopped counting until you tick it.';

/** The list's title when it opens from the moved notice. */
export const OWNER_MADE_MOVED_LIST_TITLE = 'Which of these are still yours?';

/** The list's body when it opens from the moved notice. */
export const OWNER_MADE_MOVED_LIST_BODY = 'Their folders changed. Tick the ones you made.';

/** Under the moved list: what Save does with the agents left unticked. */
export const OWNER_MADE_MOVED_LIST_UNTICKED = 'Unticked agents stay unmarked.';

/** The moved list's close button: it decides nothing, so the Inbox row stays. */
export const OWNER_MADE_MOVED_LIST_CANCEL = 'Cancel';

/** The moved notice's primary button, for one agent. */
export const OWNER_MADE_MOVED_MARK = 'Mark again';

/** The moved notice's secondary button, for one agent. */
export const OWNER_MADE_MOVED_LEAVE = 'Leave it';

/** The moved notice's primary button, for two or more agents: opens the list. */
export const OWNER_MADE_MOVED_CHOOSE = 'Choose';

/** The moved notice's secondary button, for two or more agents. */
export const OWNER_MADE_MOVED_LEAVE_ALL = 'Leave them';

/** The toast's action that takes the marks back. */
export const OWNER_MADE_UNDO = 'Undo';

/** The longest folder path the "Now in" line shows before it cuts the middle. */
const OWNER_MADE_FOLDER_CHARS = 40;

/** The longest package name a chip shows before it truncates. */
const OWNER_MADE_PACKAGE_CHARS = 24;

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

/**
 * The moved notice's title in the Inbox: one agent by name, or how many.
 *
 * @param agents - The marked agents that moved; at least one.
 */
export function ownerMadeMovedTitle(agents: readonly { name: string }[]): string {
  return agents.length === 1
    ? `${agents[0]!.name} moved, so your mark stopped counting`
    : `${agents.length} agents moved, so your marks stopped counting`;
}

/**
 * The moved notice's body.
 *
 * @param count - How many marked agents moved; at least one.
 */
export function ownerMadeMovedBody(count: number): string {
  return count === 1
    ? 'Its folder changed. Mark it again if it’s still yours.'
    : 'Their folders changed. Mark them again if they’re still yours.';
}

/**
 * The muted line naming where a moved agent is now: home as `~`, and a long path
 * cut from the middle so the folder's own name always shows whole, as
 * `~/…/harbor-operations` (the part the person recognises). Only a name too long
 * on its own is cut at its end, by the line's CSS. {@link ownerMadeNowInFull} is
 * its tooltip and accessible name.
 *
 * @param folder - The agent's folder, an absolute path.
 */
export function ownerMadeNowIn(folder: string): string {
  const short = shortenHomePath(folder);
  if (short.length <= OWNER_MADE_FOLDER_CHARS) return `Now in ${short}`;
  const leaf = short.split('/').filter(Boolean).at(-1) ?? short;
  return `Now in ${short.startsWith('~') ? '~' : ''}/…/${leaf}`;
}

/**
 * The "Now in" line with the whole path.
 *
 * @param folder - The agent's folder, an absolute path.
 */
export function ownerMadeNowInFull(folder: string): string {
  return `Now in ${folder}`;
}

/**
 * The toast once moved agents are marked again.
 *
 * @param names - The names of the agents marked again; at least one.
 */
export function ownerMadeMarkedAgain(names: readonly string[]): string {
  const subject = names.length === 1 ? `${names[0]} is` : `${names.length} agents are`;
  return `${subject} marked as made by you again.`;
}
