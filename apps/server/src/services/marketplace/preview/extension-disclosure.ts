/**
 * Each bundled mini app on a package card. Reads only preview declarations;
 * displaying them never grants access or creates a schedule.
 *
 * On an update card (DOR-4852), each app shows only what the new version
 * reaches that the installed one did not, in plain words, or no row at all.
 * Without a vouched-for installed copy the card cannot compare, so every app
 * is listed whole. Server code that runs inside DorkOS has full access
 * whatever it declares, so a change to any file it may load is new reach too:
 * the card's yes is what lets the changed code run.
 *
 * @module services/marketplace/preview/extension-disclosure
 */
import { revealHiddenCharacters } from '@dorkos/shared/marketplace-schemas';
import { runsAnyProgram } from '@dorkos/shared/extension-approval-schemas';
import type { MarketplaceFileChanges, MarketplaceRisk } from '@dorkos/shared/approval-schemas';
import type { PreviewExtension } from '../types.js';
import type { ApprovableUpdate } from '../flows/update-installed.js';
import { appReachAdded, type AppReach } from './app-reach.js';
import { describeEffectsInFull, type DisclosedEffects } from './disclosed-effects.js';

/**
 * A value written out whole, quoted and escaped, with every hidden or
 * direction-changing character shown, so it cannot forge the text around it.
 *
 * @param value - The value, as recorded.
 */
export const whole = (value: string): string => revealHiddenCharacters(JSON.stringify(value));

/** What a card needs to say which installation it is about. */
export type NamedInstallation = Pick<
  ApprovableUpdate,
  'packageName' | 'type' | 'scope' | 'projectPath' | 'agentName'
>;

/**
 * Where one installation is, in words.
 *
 * @param installation - The installation.
 */
export function placeOf(installation: Omit<NamedInstallation, 'packageName' | 'type'>): string {
  if (installation.scope === 'global' || installation.projectPath === undefined) {
    return 'for all agents';
  }
  const agent = installation.agentName ? ` for ${whole(installation.agentName)}` : '';
  return `installed in ${whole(installation.projectPath)}${agent}`;
}

/**
 * Which installation this is: its package, its type and where it is. A plugin and an agent can
 * share a name.
 *
 * @param installation - The installation.
 */
export function installationWords(installation: NamedInstallation): string {
  return `${whole(installation.packageName)} (${installation.type}, ${placeOf(installation)})`;
}

/** Ordinary tokens read plainly; unusual values keep exact boundaries and visible escapes. */
const shown = (value: string): string =>
  /^[A-Za-z0-9_./:@*+-]+$/.test(value) ? value : whole(value);

/** One app's declared places and permissions, without secret values. */
export function extensionDeclarationLines(ext: PreviewExtension): string[] {
  const isolation = ext.isolation;
  return [
    `Shows in: ${ext.slots.length ? ext.slots.map(shown).join(', ') : 'no places declared'}`,
    ...(ext.hasServer === false
      ? ['Only screens; no server code.']
      : !isolation || isolation.runtime === 'in-process'
        ? ['May run server code inside DorkOS, with full access to this computer.']
        : [
            'Runs separately from DorkOS.',
            isolation.net.length
              ? `Can connect to: ${isolation.net.map(shown).join(', ')}`
              : 'Can’t connect to the internet.',
            isolation.run.length
              ? `Can run: ${isolation.run.map(shown).join(', ')}`
              : 'Can’t run programs.',
            ...isolation.run
              .filter(runsAnyProgram)
              .map((program) => `Can run ${shown(program)}, which can run any program.`),
            isolation.agents
              ? 'Can message your agents and start chats.'
              : 'Can’t message your agents or start chats.',
          ]),
    ...(ext.secrets === undefined
      ? ['Secret declarations were not included in this preview.']
      : ext.secrets.length === 0
        ? ['No secrets declared.']
        : ext.secrets.map(
            (secret) =>
              `Secrets: ${shown(secret.key)} (${secret.required ? 'required' : 'optional'})`
          )),
  ];
}

/**
 * Every app and package-level effect, with no empty promise hiding server code.
 *
 * @param effects - What the package runs on its own, or `null` when not previewed.
 * @param extensions - Its bundled apps, or `undefined` when not previewed.
 * @param where - When its own programs start, in words.
 * @param appNote - A line said under each app, e.g. that an update's new code waits.
 * @param appLinesOf - More lines said under one app, e.g. what an update adds to it.
 */
export function describePackageInFull(
  effects: DisclosedEffects | null,
  extensions: readonly PreviewExtension[] | undefined,
  where: string,
  appNote?: string,
  appLinesOf?: (ext: PreviewExtension) => readonly string[]
): string[] {
  const appLines =
    extensions === undefined
      ? ['  Mini app details were not included in this preview.']
      : extensions.flatMap((ext) => [
          `  Mini app ${whole(ext.id)}:`,
          ...[
            ...extensionDeclarationLines(ext),
            ...(appLinesOf?.(ext) ?? []),
            ...(appNote ? [appNote] : []),
          ].map((line) => `    ${line}`),
        ]);
  // Unknown old metadata is never evidence that there is no server half.
  const mayRunServer =
    extensions === undefined || extensions.some((ext) => ext.hasServer !== false);
  return [
    ...appLines,
    ...(effects === null
      ? ['  Background work details were not included in this preview.']
      : describeEffectsInFull(effects, where, mayRunServer)),
  ];
}

/** Every app listed whole, as a card that cannot compare shows it. */
export type WholeAppRows = (
  extensions: readonly PreviewExtension[] | undefined,
  change: MarketplaceRisk['change'],
  appNote?: string
) => MarketplaceRisk[];

/** The app rows of one update, and what the in-chat cap needs to know. */
export interface UpdateAppRows {
  rows: MarketplaceRisk[];
  /** Apps whose reach is exactly what is installed: counted, not listed. */
  unchanged: number;
  /** Screens-only apps among the New or Broader rows, which the code cap skips. */
  screensOnly: number;
}

/**
 * Whether the update may change code an app's server half runs inside DorkOS.
 * A plugin's app may import, or read at run time, any file the plugin ships,
 * another app's folder included, so every changed file counts; so does a
 * change in the libraries npm installs, which the file list leaves out.
 * Without a file list the card cannot tell, so it says the code changed.
 */
function serverCodeMayChange(update: ApprovableUpdate): boolean {
  const files = update.fileChanges;
  if (!files || files.more > 0 || update.npmResolutionChanged !== false) return true;
  return files.added.length + files.changed.length + files.removed.length > 0;
}

/**
 * What one app of an update can do that its installed copy could not, in
 * words: the card's rows and its full text say the same. An app whose server
 * half runs inside DorkOS has full access, so a change to code it may load
 * counts too.
 */
function reachAddedLines(update: ApprovableUpdate, before: AppReach, after: AppReach): string[] {
  const lines = appReachAdded(before, after);
  const runsInside = after.hasServer && after.set.runtime === 'in-process';
  if (runsInside && lines.length === 0 && serverCodeMayChange(update)) {
    lines.push(
      'Its server code may have changed. It runs inside DorkOS, with full access to this computer.'
    );
  }
  return lines;
}

/**
 * The app rows of one update.
 *
 * @param update - The update the card is for.
 * @param wholeRows - How a card that cannot compare lists every app.
 * @param appNote - A line said under each app, e.g. that its new code waits.
 */
export function updateAppRows(
  update: ApprovableUpdate,
  wholeRows: WholeAppRows,
  appNote?: string
): UpdateAppRows {
  const reach = update.appReach;
  const extensions = update.extensions;
  if (!reach || !extensions) {
    const rows = wholeRows(extensions, update.installedDisclosed ? 'broader' : 'new', appNote);
    const screensOnly = (extensions ?? []).filter((ext) => ext.hasServer === false).length;
    return { rows, unchanged: 0, screensOnly };
  }
  const rows: MarketplaceRisk[] = [];
  let unchanged = 0;
  let screensOnly = 0;
  const ids = extensions.map((ext) => ext.id);
  for (const ext of extensions) {
    const before = reach.installed[ext.id];
    const after = reach.next[ext.id];
    // New to this package, or unreadable on either side: listed whole.
    if (!before || !after) {
      rows.push(...wholeRows([ext], 'new', appNote));
      if (ext.hasServer === false) screensOnly += 1;
      continue;
    }
    const lines = reachAddedLines(update, before, after);
    if (lines.length === 0) {
      unchanged += 1;
      continue;
    }
    if (!after.hasServer) screensOnly += 1;
    rows.push({
      kind: 'extension',
      change: 'broader',
      text: `The mini app ${whole(ext.id)} can do more`,
      items: [...lines, ...(appNote ? [appNote] : [])],
    });
  }
  for (const gone of Object.keys(reach.installed).filter((id) => !ids.includes(id))) {
    rows.push({
      kind: 'extension',
      change: 'removed',
      text: `The mini app ${whole(gone)} is not in this version`,
    });
  }
  return { rows, unchanged, screensOnly };
}

/**
 * What each app of an update can do that the installed version could not
 * (DOR-5660), as lines said under that app. The installed version is usually
 * the one an earlier yes covered. Only an app on both sides, and only when
 * the installed copy is vouched for (`appReach`); a new app is listed whole.
 *
 * @param update - The update the card is for.
 * @returns The lines for one app; none when it reaches nothing new.
 */
export function reachBeyondInstalled(
  update: ApprovableUpdate
): (ext: PreviewExtension) => string[] {
  const reach = update.appReach;
  return (ext) => {
    const before = reach?.installed[ext.id];
    const after = reach?.next[ext.id];
    const added = before && after ? reachAddedLines(update, before, after) : [];
    if (added.length === 0) return [];
    return [
      `Can now do more than v${revealHiddenCharacters(update.installedVersion)}, the version you approved:`,
      ...added.map((line) => `  ${line}`),
    ];
  };
}

/**
 * One line counting an update's file changes, for a card's short text.
 *
 * @param files - What the new version adds, changes and removes.
 */
export function fileCountsLine(files: MarketplaceFileChanges): string {
  const count = (list: readonly string[]) => list.length;
  const counted = `${count(files.added)} added, ${count(files.changed)} changed, ${count(files.removed)} removed`;
  return `Files: ${counted}${files.more > 0 ? `, and ${files.more} more` : ''}`;
}

/**
 * An update's file changes written out, one line per list, for the full text.
 *
 * @param files - What the new version adds, changes and removes, when known.
 */
export function describeFileChanges(files: MarketplaceFileChanges | undefined): string[] {
  if (!files) return [];
  // Each path already shows its hidden characters (`compareFiles`).
  const line = (label: string, list: readonly string[]) =>
    list.length ? [`  ${label}: ${list.map((rel) => JSON.stringify(rel)).join(', ')}`] : [];
  return [
    ...line('Files added', files.added),
    ...line('Files changed', files.changed),
    ...line('Files removed', files.removed),
    ...(files.more > 0 ? [`  …and ${files.more} more files`] : []),
  ];
}
