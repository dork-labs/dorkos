/**
 * Formatting utilities for `PermissionPreview` — converts raw server data into
 * icon/label/severity groups ready for UI rendering.
 *
 * Keeping this logic here lets UI components stay as thin presentational
 * shells with no formatting concerns.
 *
 * @module features/marketplace/lib/format-permissions
 */
import {
  describeHookEvent,
  describeNpmLibraryInline,
  describeProgramLine,
  PLUGIN_PROGRAMS_SCOPE_NOTE,
  revealHiddenCharacters,
  skillCommandKind,
  type DisclosedEffects,
  type PermissionPreview,
  type PreviewSchedule,
  type SchedulePermissionMode,
} from '@dorkos/shared/marketplace-schemas';
import { contributionWords } from '@dorkos/extension-api';
import { allowsCommands, broadCommandAllows } from '@dorkos/marketplace';
import { describePreviewSchedule, runsUnattended } from '@/layers/entities/marketplace';
import { formatDependencyRequirement } from './format-dependency-requirement';

// ---------------------------------------------------------------------------
// Output types
// ---------------------------------------------------------------------------

/** Severity level used to style a permission row. */
export type PermissionSeverity = 'info' | 'warning' | 'error';

/**
 * One line inside a row's expandable detail list — a file path plus the plain
 * word for what happens to it. Rendered monospace, because these are literal
 * paths and a person is checking them character by character.
 */
export interface PermissionDetailItem {
  /**
   * The path itself. Relative to the folder the row's label names on the file
   * headline, where that folder is stated once and repeating it on 135 lines
   * would bury the part that differs. Absolute on the escape warning, where the
   * whole point of the row is that these paths are somewhere else.
   */
  text: string;
  /** Plain-language action word: `'new'`, `'changed'`, or `'removed'`. */
  tag?: string;
  /** Severity used to tint the tag. Defaults to `'info'` when absent. */
  severity?: PermissionSeverity;
}

/**
 * A single permission row ready for UI rendering.
 *
 * `icon` is a string identifier (e.g. `'file'`, `'key'`) — icon components
 * are resolved by the caller so this lib stays free of UI imports.
 */
export interface FormattedPermission {
  /** Icon identifier string. UI layer maps this to an actual icon component. */
  icon: string;
  /** Human-readable label shown in the permission row. */
  label: string;
  /** Optional supplemental description shown below the label. */
  description?: string;
  /**
   * Lines shown below the label, one per line and always visible: for a row
   * whose items carry their own commas, where one joined line would blur
   * where one ends and the next begins.
   */
  lines?: string[];
  /** Accessible name for {@link lines}. */
  linesLabel?: string;
  /** Severity level used to style the row. Defaults to `'info'` when absent. */
  severity?: PermissionSeverity;
  /**
   * Render the label as literal code. Set for rows whose label is a verbatim
   * shell command, so it is never mistaken for prose the UI wrote.
   */
  mono?: boolean;
  /**
   * Lines revealed by an inline disclosure on this row. A summary sentence is
   * what a person skims; this is what they check before consenting.
   */
  details?: PermissionDetailItem[];
  /** Label for the disclosure that reveals {@link details}. */
  detailsLabel?: string;
}

/** Options for {@link formatPermissionPreview}. */
export interface FormatPermissionOptions {
  /**
   * The folder every changed file is expected to stay inside — the DorkOS data
   * directory for a global install, the project's `.dork` folder for an
   * agent-local one. When given, any path that escapes it earns a warning row.
   * When omitted, the check is skipped entirely rather than run against a
   * folder we are only guessing at.
   */
  installBase?: string;
}

/**
 * All permission rows grouped by category, mirroring the sections of the
 * install confirmation UI.
 */
export interface FormattedPermissionGroups {
  /** Files the package will create, modify, or delete. */
  effects: FormattedPermission[];
  /** Shell commands the package registers as harness hooks. */
  commands: FormattedPermission[];
  /**
   * What its skills can do without asking: each skill's `allowed-tools`. Its
   * own group, so "Commands this package declares" holds only commands the
   * package declares (DOR-3059).
   */
  skillAccess: FormattedPermission[];
  /** Scheduled jobs the package will create, and what each may do unattended. */
  schedules: FormattedPermission[];
  /** Secrets the package will request from the user. */
  secrets: FormattedPermission[];
  /** External hosts the package will contact. */
  hosts: FormattedPermission[];
  /** Other packages this package depends on. */
  dependencies: FormattedPermission[];
  /** Conflicts with already-installed packages. */
  conflicts: FormattedPermission[];
}

/** The parts of a preview that run on their own, and what of them could not be read. */
type RunnableParts = Pick<
  PermissionPreview,
  | 'hooks'
  | 'unreadableHooks'
  | 'mcpServers'
  | 'lspServers'
  | 'monitors'
  | 'executables'
  | 'skillTools'
  | 'skillCommands'
  | 'unreadableDeclarations'
>;

// ---------------------------------------------------------------------------
// Helpers — file paths
// ---------------------------------------------------------------------------

/**
 * The path separator a server-supplied path uses. Preview paths are built with
 * Node's `path.join` on the host, so a Windows host sends backslashes and the
 * browser must echo them back rather than normalising them into something the
 * user cannot paste into their own shell.
 */
function detectSeparator(path: string): '/' | '\\' {
  return path.includes('\\') && !path.includes('/') ? '\\' : '/';
}

/** Split a path on either separator, so mixed input still segments correctly. */
function segments(path: string): string[] {
  return path.split(/[\\/]/);
}

/**
 * The deepest folder that contains every one of `paths`.
 *
 * Returns `''` when the paths share no folder at all (bare relative file names),
 * so the caller can drop the "under X" clause instead of claiming a root that
 * does not exist.
 */
function commonDirectory(paths: string[]): string {
  const first = paths[0];
  if (first === undefined) return '';
  const separator = detectSeparator(first);

  let common = segments(first).slice(0, -1);
  for (const path of paths.slice(1)) {
    const parts = segments(path).slice(0, -1);
    let shared = 0;
    while (shared < common.length && shared < parts.length && common[shared] === parts[shared]) {
      shared += 1;
    }
    common = common.slice(0, shared);
    if (common.length === 0) break;
  }

  if (common.length === 0) return '';
  // A single empty segment is the POSIX filesystem root, which joins to ''.
  if (common.length === 1 && common[0] === '') return separator;
  return common.join(separator);
}

/** Strip `root` from the front of `path`, leaving the path untouched if it does not match. */
function relativeTo(path: string, root: string): string {
  if (root === '') return path;
  const separator = detectSeparator(path);
  const prefix = root.endsWith(separator) ? root : root + separator;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/**
 * Reduce a path to the form segment comparison can trust: forward slashes, no
 * repeated or trailing separators, no `.` segments.
 *
 * The two sides being compared are built differently. The server writes preview
 * paths with Node's `path.join`, which already normalises; the client assembles
 * the install base by concatenating a stored `projectPath` with `/.dork`, which
 * does not. A stored path with a trailing slash or a `./` prefix would otherwise
 * read as "outside your folder" for every single file — a false alarm on an
 * install that is perfectly ordinary.
 */
function normalizeForCompare(path: string): string {
  return path
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/(^|\/)\.(?=\/|$)/g, '$1')
    .replace(/\/+/g, '/')
    .replace(/(.)\/$/, '$1');
}

/**
 * Whether `path` sits inside `base`. Compares whole segments, so
 * `~/.dork-backup/x` is correctly outside `~/.dork`.
 */
function isInside(path: string, base: string): boolean {
  if (base === '') return false;
  const root = normalizeForCompare(base);
  // `base` was nothing but separators, i.e. the filesystem root: everything is inside.
  if (root === '/' || root === '') return true;
  const candidate = normalizeForCompare(path);
  return candidate === root || candidate.startsWith(`${root}/`);
}

// ---------------------------------------------------------------------------
// File changes
// ---------------------------------------------------------------------------

/** Plain words for the three things an install does to a file. */
const ACTION_WORD = {
  delete: 'removed',
  modify: 'changed',
  create: 'new',
} as const;

/** Render order: what disappears first, what changes next, what arrives last. */
const ACTION_ORDER = ['delete', 'modify', 'create'] as const;

type FileChange = PermissionPreview['fileChanges'][number];

/** Turn file changes into detail lines, removed first, alphabetical within each action. */
function toDetailItems(changes: FileChange[], root: string): PermissionDetailItem[] {
  const items: PermissionDetailItem[] = [];
  for (const action of ACTION_ORDER) {
    const matching = changes
      .filter((change) => change.action === action)
      .map((change) => relativeTo(change.path, root))
      .sort((a, b) => a.localeCompare(b));
    for (const text of matching) {
      items.push({
        text,
        tag: ACTION_WORD[action],
        // A deletion is the one effect an uninstall cannot give back, so it is
        // the one that carries a warning tint.
        ...(action === 'delete' ? { severity: 'warning' as const } : {}),
      });
    }
  }
  return items;
}

/**
 * Build the file rows of the effects group: one headline naming the shared
 * folder and a count per action, with the full path list behind a disclosure,
 * plus a warning row naming anything that lands outside the install folder.
 *
 * A count alone is not consent — the person approving an install needs to know
 * where the files go and, above all, which existing files disappear.
 */
function formatFileChanges(
  changes: FileChange[],
  installBase: string | undefined
): FormattedPermission[] {
  if (changes.length === 0) return [];

  const root = commonDirectory(changes.map((change) => change.path));
  const counts = {
    create: changes.filter((change) => change.action === 'create').length,
    modify: changes.filter((change) => change.action === 'modify').length,
    delete: changes.filter((change) => change.action === 'delete').length,
  };
  const noun = changes.length === 1 ? 'file' : 'files';
  const where = root === '' ? '' : ` under ${root}`;

  const rows: FormattedPermission[] = [
    {
      icon: 'file',
      // Every action is named even at zero: "0 removed" is the answer to the
      // question a person actually has before approving an install.
      label: `${changes.length} ${noun}${where}: ${counts.create} new, ${counts.modify} changed, ${counts.delete} removed`,
      details: toDetailItems(changes, root),
      detailsLabel: `Show ${changes.length} ${noun}`,
    },
  ];

  // No install folder (or an empty one from a config that has not loaded) means
  // there is nothing to check the paths against, so say nothing.
  if (!installBase) return rows;

  // Escapes only. The reassuring "everything stays inside X" twin was dropped:
  // the headline already names the folder every file shares, and the preview
  // builder resolves every path against the install root, so the positive row
  // could never be false — it spent the dialog's scarcest resource, vertical
  // space, restating the line above it. The warning stays as a guard, so a
  // future install flow that writes outside the target cannot do it quietly.
  const outside = changes.filter((change) => !isInside(change.path, installBase));
  if (outside.length > 0) {
    rows.push({
      icon: 'alert-triangle',
      label: `${outside.length} ${outside.length === 1 ? 'file lands' : 'files land'} outside ${installBase}.`,
      severity: 'warning' satisfies PermissionSeverity,
      // Full paths here, not relative ones — the point of this row is where.
      details: toDetailItems(outside, ''),
      detailsLabel: `Show ${outside.length} ${outside.length === 1 ? 'file' : 'files'}`,
    });
  }

  return rows;
}

/**
 * Format the `fileChanges`, `npmDependencies`, and `extensions` fields of a
 * `PermissionPreview` into the `effects` group.
 *
 * The npm row sits here rather than under "Dependencies" — that group is other
 * marketplace packages this one needs, which are a different thing from
 * third-party libraries fetched off the npm registry. It says "download"
 * because that is the part a person is consenting to: an install that reaches
 * the network before the package has run a single line.
 *
 * @param preview - Full permission preview from the server.
 * @param installBase - Folder every path is expected to stay inside, if known.
 */
function formatEffects(
  preview: PermissionPreview,
  installBase: string | undefined
): FormattedPermission[] {
  const rows: FormattedPermission[] = formatFileChanges(preview.fileChanges, installBase);

  if (preview.npmDependencies.length > 0) {
    const count = preview.npmDependencies.length;
    rows.push({
      icon: 'globe',
      // "and everything they depend on" is doing real work: `count` is what the
      // package declared, and one declared library routinely pulls dozens more
      // (`express` alone is 68 packages). A bare "Download 1 npm library" would
      // be a number a person could reasonably rely on, and it would be wrong.
      label: `Download ${count} npm ${count === 1 ? 'library' : 'libraries'} and their dependencies`,
      // Every declared library is named, not just the first few: this is the
      // row that tells a person what code is about to be fetched onto their
      // machine, and a truncated list would hide the one that matters. Each
      // says whether the package's lockfile pins it (DOR-2394), on its own
      // line, since the pin text carries commas of its own.
      lines: preview.npmDependencies.map(describeNpmLibraryInline),
      linesLabel: 'npm libraries this install downloads',
    });
  }

  for (const ext of preview.extensions) {
    // The only places it will show in, in DorkOS's words (DOR-4282).
    const places = contributionWords(ext.slots);
    rows.push({
      icon: 'puzzle',
      label: `Register UI extension: ${ext.id}`,
      description: places.length > 0 ? `Shows in: ${places.join(', ')}` : undefined,
    });
  }

  // Shortcuts in the package are not installed (DOR-2319); say which, so a
  // skill folder is not silently missing afterwards.
  for (const link of preview.skippedLinks) {
    rows.push({
      icon: 'alert-triangle',
      label: 'Part of this package won’t be installed',
      description: link.message,
      severity: 'warning' satisfies PermissionSeverity,
    });
  }

  return rows;
}

/**
 * Format the `hooks` and every program the package starts on its own (MCP and
 * language servers, monitors, `bin/` commands), plus whatever could not be
 * read, into the `commands` group.
 *
 * The label is the shell command exactly as the package wrote it — this is the
 * one fact a person needs to judge whether to trust the package, so it is never
 * paraphrased or truncated here.
 *
 * A hook declaration we could not parse is listed too, at warning severity.
 * Dropping it would render "declares commands we cannot read" identically to
 * "declares no commands", and those are very different things to be told right
 * before you click Install.
 *
 * @param preview - The runnable parts of a permission preview.
 * @param scopeNote - When the plugin's own programs start, in one sentence.
 */
function formatCommands(
  preview: RunnableParts,
  scopeNote: string = PLUGIN_PROGRAMS_SCOPE_NOTE
): FormattedPermission[] {
  const rows: FormattedPermission[] = preview.hooks.map((hook) => ({
    icon: 'terminal',
    label: revealHiddenCharacters(hook.command),
    description: hook.source
      ? `Runs ${describeHookEvent(hook.event, hook.matcher)}, while ${revealHiddenCharacters(hook.source)} is in use`
      : `Runs ${describeHookEvent(hook.event, hook.matcher)}`,
    mono: true,
  }));

  // Commands written into a skill's or command's text: Claude Code runs them
  // as it loads that skill, before the model sees it (DOR-2327).
  for (const entry of preview.skillCommands) {
    const kind = skillCommandKind(entry.source);
    rows.push({
      icon: 'terminal',
      label: revealHiddenCharacters(entry.command),
      description:
        `Runs when the ${kind} "${revealHiddenCharacters(entry.skill)}" is used (${revealHiddenCharacters(entry.source)})` +
        // Filled in before the command runs, so what runs depends on it.
        (entry.usesArguments ? '. Uses what you type after it' : ''),
      mono: true,
    });
  }

  for (const unreadable of preview.unreadableHooks) {
    rows.push({
      icon: 'alert-triangle',
      label: 'Sets up a command DorkOS couldn’t read',
      description: unreadable.event
        ? `${unreadable.path} declares "${unreadable.event}" in a form DorkOS can’t read`
        : `DorkOS can’t read ${unreadable.path}`,
      severity: 'warning' satisfies PermissionSeverity,
    });
  }

  // The programs a plugin starts on its own sit beside the hook commands, each
  // part quoted exactly as it is passed, never paraphrased. Whether they start
  // at all depends on where the plugin is installed, which the description says.
  const programRow = (label: string, name: string, local = true): FormattedPermission => ({
    icon: local ? 'terminal' : 'globe',
    label,
    description: `${name}. ${scopeNote}`,
    mono: true,
  });
  for (const server of preview.mcpServers) {
    rows.push(
      server.command !== undefined
        ? programRow(
            describeProgramLine(server.command, server.args),
            `MCP server "${server.name}"`
          )
        : programRow(
            revealHiddenCharacters(JSON.stringify(server.url ?? '')),
            `Remote MCP server "${server.name}"`,
            false
          )
    );
  }
  for (const server of preview.lspServers) {
    rows.push(
      programRow(
        describeProgramLine(server.command, server.args),
        `Language server "${server.name}"`
      )
    );
  }
  for (const monitor of preview.monitors) {
    rows.push(
      programRow(
        describeProgramLine(monitor.command),
        `Background monitor "${monitor.name}"${monitor.when ? `, ${monitor.when}` : ''}`
      )
    );
  }
  for (const name of preview.executables) {
    rows.push(programRow(describeProgramLine(name), 'Added to the agent’s commands (bin/)'));
  }

  rows.push(...formatSkillTools(preview));

  for (const unreadable of preview.unreadableDeclarations) {
    rows.push({
      icon: 'alert-triangle',
      label: 'Sets up a program DorkOS couldn’t read',
      description: unreadable.entry
        ? `${unreadable.path} declares "${unreadable.entry}" in a form DorkOS can’t read`
        : `DorkOS can’t read ${unreadable.path}`,
      severity: 'warning' satisfies PermissionSeverity,
    });
  }

  return rows;
}

/**
 * One row per skill whose `allowed-tools` lets it use tools without asking.
 * A skill is picked by the model from its description, so these are
 * permission the package grants itself. One that can run any shell command
 * (an unscoped `Bash`) is flagged, and the package's reason is shown as its
 * own words (DOR-3059).
 *
 * @param preview - The skill tools of a permission preview.
 */
function formatSkillTools(preview: Pick<PermissionPreview, 'skillTools'>): FormattedPermission[] {
  return preview.skillTools.map((entry) => {
    const skill = revealHiddenCharacters(entry.skill);
    const broad = broadCommandAllows(entry.tools).length > 0;
    const reason =
      entry.reason !== undefined
        ? ` The package says why: ${revealHiddenCharacters(JSON.stringify(entry.reason))}`
        : '';
    return {
      icon: 'key',
      label: entry.tools.map((t) => revealHiddenCharacters(JSON.stringify(t))).join(', '),
      description:
        (broad
          ? `Skill "${skill}" can run any shell command without asking.`
          : `Skill "${skill}" can use these without asking.`) + reason,
      mono: true,
      ...(broad ? { severity: 'warning' satisfies PermissionSeverity } : {}),
    };
  });
}

/**
 * Format the `schedules` field into the `schedules` group.
 *
 * The sentence itself comes from `describePreviewSchedule` in
 * `entities/marketplace`, because the agent arrival confirm has to say exactly
 * the same thing about exactly the same job (DOR-644) and two copies would
 * drift. A job that runs unattended without asking is flagged at warning
 * severity here, which is this dialog's own concern: the arrival confirm's
 * ledger has no severity column.
 *
 * @param preview - The scheduled jobs of a permission preview.
 */
function formatSchedules(preview: Pick<PermissionPreview, 'schedules'>): FormattedPermission[] {
  return preview.schedules.map((schedule) => ({
    icon: 'clock',
    label: schedule.name,
    description: describePreviewSchedule(schedule),
    severity: (runsUnattended(schedule.permissionMode) && schedule.startsEnabled
      ? 'warning'
      : 'info') satisfies PermissionSeverity,
  }));
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Join clauses the way somebody would say them: `a`, `a and b`, `a, b and c`.
 */
function joinClauses(clauses: string[]): string {
  if (clauses.length <= 1) return clauses[0] ?? '';
  return `${clauses.slice(0, -1).join(', ')} and ${clauses[clauses.length - 1]}`;
}

/**
 * The whole install in one line: what lands on disk, and whether anything in
 * it runs.
 *
 * **It exists to give the sections underneath a reading order** (DOR-1757).
 * Seven headings, each deciding for itself how much to open, is locally
 * sensible and globally unbounded — a package with a few rows in each optional
 * group opened all of them, and roughly twenty rows under seven uppercase
 * headings is what makes a first security decision read as "this is
 * complicated". Nothing is removed to make room for this; it is the summary a
 * person can act on before deciding which section to expand.
 *
 * **The two clauses are the two questions, in the order they are asked.** What
 * arrives, changes and disappears is the consent question; whether the package
 * brings a command is the trust one, and "Declares no commands" is worth saying
 * out loud because it is the reassuring answer and it is usually true.
 *
 * The numbers are the same ones the effects section counts, so the line can
 * never disagree with the rows it sits above.
 *
 * @param preview - Raw `PermissionPreview` from the server.
 * @returns One sentence per question, ready to render.
 */
export function summarizePermissionPreview(preview: PermissionPreview): string {
  const counts = {
    create: preview.fileChanges.filter((change) => change.action === 'create').length,
    modify: preview.fileChanges.filter((change) => change.action === 'modify').length,
    delete: preview.fileChanges.filter((change) => change.action === 'delete').length,
  };

  // The noun rides the FIRST clause that is present, so "Changes 3 files and
  // removes 1" reads as English whichever actions a package happens to have.
  const parts: { verb: string; count: number }[] = [
    { verb: 'Adds', count: counts.create },
    { verb: 'Changes', count: counts.modify },
    { verb: 'Removes', count: counts.delete },
  ].filter((part) => part.count > 0);

  const clauses = parts.map((part, index) => {
    const verb = index === 0 ? part.verb : part.verb.toLowerCase();
    const noun = index === 0 ? ` ${part.count === 1 ? 'file' : 'files'}` : '';
    return `${verb} ${part.count}${noun}`;
  });
  const files = clauses.length === 0 ? 'Changes no files' : joinClauses(clauses);

  const commands =
    preview.hooks.length + preview.skillCommands.length + preview.unreadableHooks.length;
  const declares =
    commands === 0
      ? 'Declares no commands'
      : `Declares ${commands} ${commands === 1 ? 'command' : 'commands'}`;

  // Only what it could read: an unreadable declaration has its own warning row,
  // and counting it here would claim a program is known to start.
  const programs =
    preview.mcpServers.length +
    preview.lspServers.length +
    preview.monitors.length +
    preview.executables.length;
  const own =
    programs === 0 ? '' : ` Includes ${programs} ${programs === 1 ? 'program' : 'programs'}.`;

  // A skill's `allowed-tools` runs commands too, without a hook (DOR-3059), so
  // "Declares no commands" alone would undersell a skill allowed `Bash`.
  // "Shell", because "commands" above means the package's own commands.
  const skillAllows = preview.skillTools.map((entry) => entry.tools);
  const broadSkills = skillAllows.filter((tools) => broadCommandAllows(tools).length > 0).length;
  const shellSkills = skillAllows.filter(allowsCommands).length;
  const skillsInIt = (n: number) => (n === 1 ? 'A skill in it' : `${n} skills in it`);
  const allowed =
    broadSkills > 0
      ? ` ${skillsInIt(broadSkills)} can run any shell command without asking.`
      : shellSkills > 0
        ? // Not "some": a scoped allow DorkOS reads as narrow may still run more.
          ` ${skillsInIt(shellSkills)} can run shell commands without asking.`
        : '';

  return `${files}. ${declares}.${own}${allowed}`;
}

/**
 * Normalise a `PermissionPreview` into icon/label/severity groups ready for
 * UI rendering.
 *
 * The returned object mirrors the sections of the install confirmation dialog.
 * Each entry carries an `icon` string, a `label`, an optional `description`,
 * an optional `severity`, and — for the file effects — an optional `details`
 * list of paths behind a disclosure.
 *
 * @param preview - Raw `PermissionPreview` from the server.
 * @param options - Formatting context, e.g. the folder the install targets.
 * @returns Grouped and formatted permission rows.
 */
export function formatPermissionPreview(
  preview: PermissionPreview,
  options: FormatPermissionOptions = {}
): FormattedPermissionGroups {
  return {
    effects: formatEffects(preview, options.installBase),

    commands: formatCommands({ ...preview, skillTools: [] }),

    skillAccess: formatSkillTools(preview),

    schedules: formatSchedules(preview),

    secrets: preview.secrets.map((s) => ({
      icon: 'key',
      label: s.key + (s.required ? '' : ' (optional)'),
      description: s.description,
      severity: (s.required ? 'warning' : 'info') satisfies PermissionSeverity,
    })),

    hosts: preview.externalHosts.map((host) => ({
      icon: 'globe',
      label: host,
    })),

    dependencies: preview.requires.map(formatDependencyRequirement),

    conflicts: preview.conflicts.map((conflict) => ({
      icon: 'alert-triangle',
      label: conflict.description,
      description: conflict.conflictingPackage
        ? `Conflicts with: ${conflict.conflictingPackage}`
        : undefined,
      severity: (conflict.level === 'error' ? 'error' : 'warning') satisfies PermissionSeverity,
    })),
  };
}

/** Where an update lands, which decides whether its own programs start at all. */
export type DisclosureScope = 'global' | 'project';

/**
 * When a plugin's own programs start, for an update in a known place: a global
 * package is loaded into every session; a project's copy is written as files
 * for the project's agent tools, and its servers, monitors and `bin/` commands
 * are not started from it.
 */
const PROGRAMS_START: Record<DisclosureScope, string> = {
  global: 'Starts in every chat.',
  project: 'Declared, but not started for a project install.',
};

/**
 * Rows for everything a disclosure says a new version runs: each command and
 * when it runs, each program with where it starts, each skill's tools, and each
 * scheduled job. The same rows, in the same words, as the install preview's
 * commands and schedules groups, so a person reads one vocabulary on every
 * consent surface. The update confirm shows these under each package, and the
 * apply sends the same disclosure back, so what a person approves is what
 * they read (DOR-2306).
 *
 * @param effects - What a new version runs, as the update check reported it.
 * @param scope - Where the installation is, which decides when programs start.
 * @returns One row per thing it runs; empty when it runs nothing on its own.
 */
export function formatDisclosedEffects(
  effects: DisclosedEffects,
  scope: DisclosureScope
): FormattedPermission[] {
  const parts: RunnableParts = {
    hooks: effects.hooks.map((hook) => ({
      event: hook.event,
      ...(hook.matcher !== null && { matcher: hook.matcher }),
      command: hook.command,
      ...(hook.source !== null && { source: hook.source }),
    })),
    unreadableHooks: [],
    mcpServers: effects.mcpServers.map((server) => ({
      name: server.name,
      transport: server.transport,
      ...(server.command !== null && { command: server.command, args: server.args }),
      ...(server.url !== null && { url: server.url }),
    })),
    lspServers: effects.lspServers.map(({ name, command, args }) => ({ name, command, args })),
    monitors: effects.monitors.map(({ name, command, when }) => ({
      name,
      command,
      ...(when !== null && { when }),
    })),
    executables: effects.executables,
    skillTools: effects.skillTools,
    skillCommands: effects.skillCommands,
    unreadableDeclarations: [],
  };
  const schedules: PreviewSchedule[] = effects.schedules.map((job) => ({
    name: job.name,
    cron: job.cron,
    // The server clamps a packaged job's mode before disclosing it, so it is
    // always one of the known modes; the wire carries it as a plain string.
    permissionMode: job.permissionMode as SchedulePermissionMode,
    startsEnabled: job.startsEnabled,
  }));
  return [...formatCommands(parts, PROGRAMS_START[scope]), ...formatSchedules({ schedules })];
}

/** How one thing a new version runs compares with the version installed now. */
export type DisclosureChange = 'new' | 'changed' | 'unchanged' | 'unknown';

/** One row of what a new version runs, and how it compares with what is installed. */
export interface DisclosureRow {
  /** The row, formatted exactly as the install preview formats it. */
  row: FormattedPermission;
  /**
   * `new` for something the installed version does not run, `changed` for a
   * named server, monitor, skill or job it runs differently, `unchanged` for
   * something it runs exactly so, `unknown` when what is installed could not
   * be read.
   */
  change: DisclosureChange;
  /**
   * For a `changed` row: the same named item as the installed version runs
   * it, formatted the same way, so the person sees the old value beside the
   * new one rather than only being told it changed.
   */
  previous?: FormattedPermission;
}

/** A disclosure with nothing in it, to hold one item at a time. */
const NOTHING_DISCLOSED: DisclosedEffects = {
  hooks: [],
  schedules: [],
  mcpServers: [],
  lspServers: [],
  monitors: [],
  executables: [],
  skillTools: [],
  skillCommands: [],
};

/** The kinds of things a disclosure lists, in the order rows are shown. */
const DISCLOSURE_KINDS = [
  'hooks',
  'skillCommands',
  'mcpServers',
  'lspServers',
  'monitors',
  'executables',
  'skillTools',
  'schedules',
] as const;

/** The name a named item goes by, so a changed one is told from a new one. */
function nameOf(kind: (typeof DISCLOSURE_KINDS)[number], item: unknown): string | undefined {
  // A command is its own identity: an edited one reads as new, beside the old.
  if (kind === 'hooks' || kind === 'skillCommands' || kind === 'executables') return undefined;
  if (kind === 'skillTools') return (item as { source: string }).source;
  return (item as { name: string }).name;
}

/**
 * Everything a new version runs, one row per thing, each marked against the
 * version installed now, so a confirm step can lead with what is new and fold
 * what is not. The rows are the same ones {@link formatDisclosedEffects} makes,
 * so the list a person approves is unchanged: only its order and marks differ.
 *
 * @param next - What the new version runs.
 * @param installed - What the installed version runs; `null` or absent when it
 *   could not be read, which marks every row `unknown`.
 * @param scope - Where the installation is, which decides when programs start.
 * @returns One row per thing the new version runs, in the preview's order.
 */
export function formatDisclosureChanges(
  next: DisclosedEffects,
  installed: DisclosedEffects | null | undefined,
  scope: DisclosureScope
): DisclosureRow[] {
  const rows: DisclosureRow[] = [];
  const formatOne = (kind: (typeof DISCLOSURE_KINDS)[number], item: unknown) =>
    formatDisclosedEffects({ ...NOTHING_DISCLOSED, [kind]: [item] } as DisclosedEffects, scope)[0];
  for (const kind of DISCLOSURE_KINDS) {
    for (const item of next[kind] as unknown[]) {
      const row = formatOne(kind, item);
      if (!row) continue;
      const change = changeOf(kind, item, installed);
      const before =
        change === 'changed'
          ? (installed![kind] as unknown[]).find((old) => nameOf(kind, old) === nameOf(kind, item))
          : undefined;
      const previous = before === undefined ? undefined : formatOne(kind, before);
      rows.push({ row, change, ...(previous && { previous }) });
    }
  }
  return rows;
}

/** How one item compares with what is installed. */
function changeOf(
  kind: (typeof DISCLOSURE_KINDS)[number],
  item: unknown,
  installed: DisclosedEffects | null | undefined
): DisclosureChange {
  if (!installed) return 'unknown';
  const before = installed[kind] as unknown[];
  const same = JSON.stringify(item);
  if (before.some((old) => JSON.stringify(old) === same)) return 'unchanged';
  const name = nameOf(kind, item);
  if (name !== undefined && before.some((old) => nameOf(kind, old) === name)) return 'changed';
  return 'new';
}
