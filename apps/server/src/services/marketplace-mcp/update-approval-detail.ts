/**
 * The full text of an update approval card: every reinstall, where it is, from
 * which version to which, and everything its new version would run.
 *
 * A person approving an update approves new code: hook commands that run in
 * their sessions, scheduled jobs, and MCP servers that start in every session a
 * global plugin loads in. So this is the card's `detail`, the one field a
 * person reads in full, and every value is written out whole and escaped
 * (`JSON.stringify`) rather than shortened the way the summary sentence is: a
 * command cut at 80 characters is a command nobody read. When the whole list
 * cannot fit on a card, the caller refuses rather than cut it
 * ({@link UPDATE_DETAIL_MAX_LENGTH}).
 *
 * @module services/marketplace-mcp/update-approval-detail
 */
import { APPROVAL_DETAIL_MAX_LENGTH } from '@dorkos/shared/approval-schemas';
import {
  NPM_RESOLUTION_CHANGED_LINE,
  revealHiddenCharacters,
} from '@dorkos/shared/marketplace-schemas';
import {
  describeFileChanges,
  describePackageInFull,
  reachBeyondInstalled,
} from '../marketplace/preview/extension-disclosure.js';
import type { ApprovableUpdate } from '../marketplace/flows/update-installed.js';
import { describeUpdateLibraries } from './npm-library-lines.js';

/** The longest detail a card stores; a longer list is refused, never cut. */
export const UPDATE_DETAIL_MAX_LENGTH = APPROVAL_DETAIL_MAX_LENGTH;

/**
 * Said under each app an update brings. An app's code runs only on a person's
 * yes to its exact files (DOR-4895). This card binds the new version's files,
 * so for an app the person already allowed, and whose files were still the
 * ones they allowed, a yes here is that yes: its approval moves to the new
 * files (DOR-4987, `extensions/pin/update-carry.ts`). An app never allowed,
 * or one whose files changed since (an edit, or a copy DorkOS saved beside a
 * file the person changed), still waits in Activity, and so does anything new
 * it asks to reach: wider permissions, or a new place (the app keeps running;
 * only the place waits, `places-only-update.ts`). A source the person trusts
 * outright (`extensions.trustedSources`) runs without asking.
 */
const UPDATE_APP_WAITS =
  'If you allowed it before and its files haven’t changed since, this OK covers its new code. Otherwise it waits in Activity, and so does anything new it asks to reach, unless you trust its source.';

/**
 * The most apps an update says {@link UPDATE_APP_WAITS} under one by one. Past
 * it the line is said once for the package ({@link updateAppsWait}), so a
 * many-app update is not pushed past what a card can hold and refused.
 */
const UPDATE_APP_NOTE_PER_APP_MAX = 3;

/**
 * {@link UPDATE_APP_WAITS}, said once for every app an update brings.
 *
 * @param count - How many apps it brings.
 */
function updateAppsWait(count: number): string {
  return `All ${count.toLocaleString('en-US')} mini apps: ones you allowed, unchanged since, keep running on the new code; others, and anything new they ask to reach, wait in Activity unless you trust their source.`;
}

/**
 * The line said under each app of this update, or none when it brings too many
 * to say it each time.
 *
 * @param update - The reinstall.
 */
export function perAppWaitNote(update: ApprovableUpdate): string | undefined {
  const count = update.extensions?.length ?? 0;
  return count <= UPDATE_APP_NOTE_PER_APP_MAX ? UPDATE_APP_WAITS : undefined;
}

/**
 * The line said once for this update's apps, when there are too many to say it
 * under each.
 *
 * @param update - The reinstall.
 */
export function packageWaitNote(update: ApprovableUpdate): string | undefined {
  const count = update.extensions?.length ?? 0;
  const wait = count > UPDATE_APP_NOTE_PER_APP_MAX ? updateAppsWait(count) : undefined;
  // An undo says so in its note too; its card's headline says it first (DOR-4852).
  return update.revert ? [UNDO_NOTE, wait].filter(Boolean).join(' ') : wait;
}

/** What an undo's card says first (DOR-4852). */
const UNDO_NOTE = 'Undo: puts back the version from before the last update. This can’t be undone.';

/**
 * A value written out whole, quoted and escaped, with every hidden or
 * direction-changing character shown, so it cannot forge the text around it.
 */
const whole = (value: string): string => revealHiddenCharacters(JSON.stringify(value));

/**
 * Where one installation is, in words.
 *
 * @param update - The reinstall.
 */
export function placeOf(update: ApprovableUpdate): string {
  if (update.scope === 'global' || update.projectPath === undefined) return 'for all agents';
  const agent = update.agentName ? ` for ${whole(update.agentName)}` : '';
  return `installed in ${whole(update.projectPath)}${agent}`;
}

/**
 * When a plugin's own programs start, for this installation: a global plugin is
 * loaded into every session (`plugin-activation.ts`); a project's copy is
 * projected as files, and its MCP and language servers, monitors and `bin/`
 * commands are not among them.
 *
 * @param update - The reinstall.
 */
export function whenProgramsStart(update: ApprovableUpdate): string {
  return update.scope === 'global'
    ? 'in every chat'
    : 'declared, but not started for a project install';
}

/**
 * Every reinstall, one block each, in the order given. The npm libraries the
 * new version downloads close each block, marked against the installed copy,
 * with one line when it also changes which exact library versions npm
 * fetches (DOR-2393).
 *
 * @param updates - The reinstalls a person is asked to approve.
 * @returns The card's detail text. May exceed {@link UPDATE_DETAIL_MAX_LENGTH};
 *   the caller refuses rather than store a cut list.
 */
export function describeUpdatesInFull(updates: readonly ApprovableUpdate[]): string {
  return updates
    .map((update) => {
      const once = packageWaitNote(update);
      return [
        `${whole(update.packageName)} (${update.type}, ${placeOf(update)}): ${whole(update.installedVersion)} → ${whole(update.latestVersion)}`,
        `  at ${whole(update.installPath)}`,
        ...describePackageInFull(
          update.disclosed,
          update.extensions,
          whenProgramsStart(update),
          perAppWaitNote(update),
          reachBeyondInstalled(update)
        ),
        ...(once ? [`  ${once}`] : []),
        ...describeUpdateLibraries(update.npmDependencies ?? [], update.installedNpmDependencies),
        ...(update.npmResolutionChanged ? [`  ${NPM_RESOLUTION_CHANGED_LINE}`] : []),
        ...describeFileChanges(update.fileChanges),
      ].join('\n');
    })
    .join('\n\n');
}
