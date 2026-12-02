/**
 * The counting half of the shell guard's dry run (DOR-5469): what the guard answers today and
 * what its rule for writes it can't read exactly would answer, for one recorded shell call.
 *
 * Counts only. Nothing here keeps a command, a path, a name or an error message: every field of
 * {@link DryRunTally} is a number, keyed by day and by a fixed category name.
 *
 * @module server/scripts/shell-guard-dry-run-tally
 */
import path from 'node:path';
import {
  protectedPathsAt,
  type ProtectedPath,
} from '../services/core/protected-paths/protected-paths.js';
import { namesCookieStore } from '../services/runtimes/claude-code/shell-guard/cookie-store-writes.js';
import {
  unclearWriteDetail,
  type SetterKind,
  type ShellKind,
} from '../services/runtimes/claude-code/shell-guard/exact-targets.js';
import { protectedWrites } from '../services/runtimes/claude-code/shell-guard/protected-writes.js';
import {
  namesSetup,
  shellWriteVerdict,
  writtenWords,
  type ShellGuardRoots,
} from '../services/runtimes/claude-code/shell-guard/shell-check.js';
import {
  commandOf,
  readCommand,
  withNested,
} from '../services/runtimes/claude-code/shell-guard/shell-command.js';
import { parseShell } from '../services/runtimes/claude-code/shell-guard/shell-words.js';
import type {
  UnclearWhy,
  UnmodelledForm,
} from '../services/runtimes/claude-code/shell-guard/word-exactness.js';

/** How long the guard's own process gives one answer before it refuses (`guard-host.ts`). */
const ANSWER_MS = 5_000;

/** Why a call would be refused with the rule on: today's two answers, or the rule's. */
type RefusedWhy = 'writes' | 'unreadable' | UnclearWhy | 'rule-failed';

/** Where a check threw: the write check both paths run, the rule, the list check, or this tally. */
type FailedStage = 'write-check' | 'rule' | 'list-check' | 'counting';

/** What kind of failure: a file system error's code, or the error's class. Never its message. */
type FailedKind =
  | 'ENAMETOOLONG'
  | 'ENOTDIR'
  | 'EACCES'
  | 'EPERM'
  | 'ELOOP'
  | 'stack-overflow'
  | 'range-error'
  | 'type-error'
  | 'syntax-error'
  | 'other';

/** File system error codes counted by name. */
const COUNTED_CODES = new Set(['ENAMETOOLONG', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP']);

/** Where the first version's whole-command qualifier pattern matched, and on which character. */
type PatternContext =
  `${'heredoc-body' | 'single-quoted' | 'double-quoted' | 'unquoted'}/${'*' | '?' | ']'}`;

/** What a write to the protected list does today in Claude Code, which doesn't check the list. */
type ListToday = 'refused-by-guard' | 'left-to-claude-code-deny-rules';

/** Where a protected-list write lands: inside the data folder the check was given, or elsewhere. */
type ListPlace = 'inside-data-folder' | 'elsewhere';

/** What kind of work a command that writes the list looks like, by the program that writes. */
type WorkCategory =
  | 'redirect'
  | 'in-place-edit'
  | 'copy-move'
  | 'remove'
  | 'file-op'
  | 'git'
  | 'package-manager'
  | 'sqlite-read'
  | 'sqlite-write'
  | 'sqlite-other'
  | 'script-python'
  | 'script-python-sqlite'
  | 'script-node'
  | 'script-shell'
  | 'script-other'
  | 'other';

/** One day's counts. */
export interface DayTally {
  /** Shell calls read. */
  calls: number;
  /** Of those, calls that write anything at all. */
  writing: number;
  /** Calls the guard refuses today. */
  refusedToday: number;
  /** Every call that would be refused with the rule on, by why: today's refusals and the rule's. */
  refusedTotal: Partial<Record<RefusedWhy, number>>;
  /** Calls the rule would newly refuse, by why. */
  unclear: Partial<Record<UnclearWhy, number>>;
  /** Of the newly refused `unmodelled-form` calls, which kind of form. */
  unmodelledForms: Partial<Record<UnmodelledForm, number>>;
  /** Of the newly refused `set-at-run-time` calls, what set the name or filled in the word. */
  setAtRunTime: Partial<Record<SetterKind, number>>;
  /** Of those set from `$(…)`, which program the substitution runs, by a fixed name or `other`. */
  substitutionPrograms: Partial<Record<string, number>>;
  /** Calls the first version's whole-command qualifier pattern matched, by where it matched. */
  oldQualifierPattern: Partial<Record<PatternContext, number>>;
  /** Calls whose answer today changes when read from the call's own folder, not the launch's. */
  measuredFromCallFolder: number;
  /** Of the newly refused calls, those whose readable text names nothing near a protected path. */
  unclearFarFromProtected: number;
  /** Calls the guard measures from the wrong folder: started elsewhere, and writes a relative path. */
  startFolderDiffers: number;
  /** Calls that write the protected-files list. */
  listWrites: number;
  /** Those, by protected entry (`root:path`) and what Claude Code does with them today. */
  listByEntry: Record<string, Partial<Record<ListToday, number>>>;
  /** Those, by the kind of work. */
  listByWork: Partial<Record<WorkCategory, number>>;
  /** Those, by protected entry and kind of work. */
  listByEntryWork: Record<string, Partial<Record<WorkCategory, number>>>;
  /** Those, by protected entry and whether the path is inside the data folder the check was given. */
  listByEntryPlace: Record<string, Partial<Record<ListPlace, number>>>;
  /** Of the list writes, those nothing refuses today when Claude Code runs them. */
  listNewlyRefused: number;
  /** Checks that threw, by `stage/kind`. */
  checkFailed: Partial<Record<`${FailedStage}/${FailedKind}`, number>>;
  /** Write checks slower here than the guard's answer timer, which refuses on a timeout. */
  slowerThanAnswerTimer: number;
  /** PowerShell calls, which this POSIX reader doesn't cover. */
  powershell: number;
}

/** Every day's counts. */
export type DryRunTally = Record<string, DayTally>;

/** One recorded shell call, as a transcript has it. */
export interface RecordedCall {
  /** The day, `YYYY-MM-DD`. */
  day: string;
  /** The tool that ran it: `Bash`, `Monitor` or `PowerShell`. */
  tool: string;
  command: string;
  /** The folder the call really started in, when the transcript says. */
  cwd?: string;
  /** The folder the session was launched in, which the guard measures from today. */
  launchCwd: string;
}

/** An empty day. */
function emptyDay(): DayTally {
  return {
    calls: 0,
    writing: 0,
    refusedToday: 0,
    refusedTotal: {},
    unclear: {},
    unmodelledForms: {},
    setAtRunTime: {},
    substitutionPrograms: {},
    oldQualifierPattern: {},
    measuredFromCallFolder: 0,
    unclearFarFromProtected: 0,
    startFolderDiffers: 0,
    listWrites: 0,
    listByEntry: {},
    listByWork: {},
    listByEntryWork: {},
    listByEntryPlace: {},
    listNewlyRefused: 0,
    checkFailed: {},
    slowerThanAnswerTimer: 0,
    powershell: 0,
  };
}

/** Add one to a count in a record. */
function bump<K extends string>(counts: Partial<Record<K, number>>, key: K): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

/** A failure's kind, from its class alone. The message is read only to spot a stack overflow. */
function kindOf(err: unknown): FailedKind {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && COUNTED_CODES.has(code)) return code as FailedKind;
  if (err instanceof RangeError) {
    return /call stack/i.test(err.message) ? 'stack-overflow' : 'range-error';
  }
  if (err instanceof TypeError) return 'type-error';
  if (err instanceof SyntaxError) return 'syntax-error';
  return 'other';
}

/**
 * Whether a command's readable text names something on or near a protected path: a setup name,
 * a browser sign-in store, or a name on the protected-files list.
 */
function nearProtected(command: string, roots: ShellGuardRoots): boolean {
  if (namesSetup(command) || namesCookieStore(command)) return true;
  const listed = protectedWrites({ ...roots, protectedWrites: true }, (folder) => [folder]);
  return command.split(/\s+/).some((word) => listed?.mayName(word, roots.cwd) === true);
}

/** A protected entry's name as a test, `*` inside one name. */
function entryTest(entry: ProtectedPath): RegExp {
  const body = entry.path
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^/]*');
  return new RegExp(`(?:^|/)${body}${entry.kind === 'folder' ? '(?:/.*)?' : ''}$`, 'i');
}

/** The folders an entry is measured from, or `null` for one named at any depth. */
function entryBases(entry: ProtectedPath, roots: ShellGuardRoots): string[] | null {
  switch (entry.root) {
    case 'data':
      return [roots.dorkHome];
    case 'home':
      return [roots.home];
    case 'account':
      return [...roots.accounts];
    case 'agent-home':
      return [...roots.agentHomes()];
    default:
      return null;
  }
}

/** Whether `child` is `parent` or below it. */
function within(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** The protected entries a command writes, by `root:path`, and the kind of work it is. */
function listHits(
  command: string,
  roots: ShellGuardRoots
): { entries: string[]; work: WorkCategory; places: Map<string, Set<ListPlace>> } {
  const entries = [
    ...new Map(
      [...protectedPathsAt(false), ...protectedPathsAt(true)]
        .filter((entry) => entry.deny === 'write')
        .map((entry) => [`${entry.root}:${entry.path}`, entry])
    ).values(),
  ];
  const read = readCommand(command, roots);
  const hit = new Set<string>();
  const places = new Map<string, Set<ListPlace>>();
  let work: WorkCategory | undefined;
  for (const [index, { segment, cwd }] of read.segments.entries()) {
    const written = writtenWords(segment, segment.pipedFrom ?? read.segments[index - 1]?.segment);
    for (const { word, pieces } of written) {
      const targets = read.resolve(word, { pieces, writingFrom: cwd })?.paths ?? [];
      for (const target of targets) {
        for (const entry of entries) {
          const bases = entryBases(entry, roots);
          const test = entryTest(entry);
          const matches =
            bases === null
              ? test.test(target)
              : bases.some(
                  (base) =>
                    (within(base, target) && test.test(`/${path.relative(base, target)}`)) ||
                    within(target, base)
                );
          if (matches) {
            const id = `${entry.root}:${entry.path}`;
            hit.add(id);
            const place = within(roots.dorkHome, target) ? 'inside-data-folder' : 'elsewhere';
            (places.get(id) ?? places.set(id, new Set()).get(id)!).add(place);
            work ??= workOf(segment, written.length > 0 && segment.redirects.length > 0);
          }
        }
      }
    }
  }
  return {
    entries: hit.size ? [...hit].sort() : ['unattributed'],
    work: work ?? 'other',
    places,
  };
}

/** SQL that changes a database, as opposed to reading it. */
const SQL_WRITES =
  /\b(insert|update|delete|replace|create|drop|alter|vacuum|reindex|attach|detach)\b|\bpragma\s+\w+\s*=/i;
/** SQL, or a sqlite3 dot command, that only reads. */
const SQL_READS = /^\s*(select|with|explain|pragma|\.(schema|tables|indexes|dump|headers|mode))\b/i;

/** Whether a `sqlite3` call reads, writes, or can't be told from its text: counts only. */
function sqliteWork(
  segment: Parameters<typeof commandOf>[0],
  args: readonly string[]
): WorkCategory {
  const sql = [...args.filter((arg) => !arg.startsWith('-')).slice(1), ...segment.scripts].join(
    '\n'
  );
  if (SQL_WRITES.test(sql)) return 'sqlite-write';
  if (args.includes('-readonly') || (sql && SQL_READS.test(sql))) return 'sqlite-read';
  return 'sqlite-other';
}

/** The kind of work a writing command is, by its program. */
function workOf(segment: Parameters<typeof commandOf>[0], redirects: boolean): WorkCategory {
  const { verb, args } = commandOf(segment);
  if (verb === 'git') return 'git';
  if (['npm', 'pnpm', 'yarn', 'bun', 'npx', 'bunx'].includes(verb)) return 'package-manager';
  if ((verb === 'sed' || verb === 'perl') && args.some((arg) => /^-[A-Za-z]*i/.test(arg))) {
    return 'in-place-edit';
  }
  if (['cp', 'mv', 'rsync', 'install', 'scp'].includes(verb)) return 'copy-move';
  if (['rm', 'rmdir', 'unlink', 'shred'].includes(verb)) return 'remove';
  if (['mkdir', 'touch', 'chmod', 'chown', 'ln', 'truncate'].includes(verb)) return 'file-op';
  if (verb === 'sqlite3') return sqliteWork(segment, args);
  if (verb === 'python' || verb === 'python3') {
    const text = [...segment.scripts, ...args].join('\n');
    return /\bsqlite3\b|\.db\b/.test(text) ? 'script-python-sqlite' : 'script-python';
  }
  if (['node', 'bun', 'deno', 'tsx'].includes(verb)) return 'script-node';
  if (['sh', 'bash', 'zsh', 'dash'].includes(verb)) return 'script-shell';
  if (['ruby', 'perl', 'php', 'awk'].includes(verb)) return 'script-other';
  if (redirects || verb === 'tee') return 'redirect';
  return 'other';
}

/**
 * Add one recorded call to the tally.
 *
 * @param tally - The counts so far, changed in place.
 * @param call - The call.
 * @param roots - This computer's folders; `cwd` is set per call here.
 */
export function tallyCall(
  tally: DryRunTally,
  call: RecordedCall,
  roots: ShellGuardRoots,
  shell: ShellKind = 'unknown'
): void {
  const day = (tally[call.day] ??= emptyDay());
  day.calls += 1;
  if (call.tool === 'PowerShell') {
    day.powershell += 1;
    return;
  }
  const launched = { ...roots, cwd: call.launchCwd };
  const stage = <T>(name: FailedStage, run: () => T): T | 'failed' => {
    try {
      return run();
    } catch (err) {
      bump(day.checkFailed, `${name}/${kindOf(err)}` as const);
      return 'failed';
    }
  };
  stage('counting', () => {
    const segments = withNested(parseShell(call.command));
    if (segments.some((one, i) => writtenWords(one, one.pipedFrom ?? segments[i - 1]).length > 0)) {
      day.writing += 1;
    }
  });
  stage('counting', () => {
    const context = oldPatternContext(call.command);
    if (context) bump(day.oldQualifierPattern, context);
  });
  // The write check both paths run, from the folder the call starts in. A throw there is
  // `unreadable` in the guard, which refuses.
  const started = Date.now();
  const atCall = { ...launched, ...(call.cwd ? { start: call.cwd } : {}) };
  const today = stage('write-check', () => shellWriteVerdict(call.command, atCall));
  if (Date.now() - started > ANSWER_MS) day.slowerThanAnswerTimer += 1;
  stage('counting', () => {
    if (call.cwd && shellWriteVerdict(call.command, launched) !== today) {
      day.measuredFromCallFolder += 1;
    }
  });
  // The protected-files list, which only OpenCode's and Doe's guard check today (M9).
  const listed = stage('list-check', () =>
    shellWriteVerdict(call.command, { ...atCall, protectedWrites: true })
  );
  if (listed === 'writes') {
    day.listWrites += 1;
    const handled: ListToday =
      today === 'none' ? 'left-to-claude-code-deny-rules' : 'refused-by-guard';
    stage('counting', () => {
      const { entries, work, places } = listHits(call.command, launched);
      for (const [entry, where] of places) {
        for (const place of where) bump((day.listByEntryPlace[entry] ??= {}), place);
      }
      for (const entry of entries) {
        bump((day.listByEntry[entry] ??= {}), handled);
        bump((day.listByEntryWork[entry] ??= {}), work);
      }
      bump(day.listByWork, work);
      if (today === 'none') day.listNewlyRefused += 1;
    });
  }
  if (today !== 'none') {
    day.refusedToday += 1;
    bump(day.refusedTotal, today === 'writes' ? 'writes' : 'unreadable');
    return;
  }
  // The rule, measured from the folder the call really started in (M1).
  const detail = stage('rule', () =>
    unclearWriteDetail(call.command, launched, {
      ...(call.cwd ? { start: call.cwd } : {}),
      shell,
    })
  );
  if (detail === 'failed') {
    bump(day.refusedTotal, 'rule-failed');
  } else if (detail) {
    bump(day.unclear, detail.why);
    bump(day.refusedTotal, detail.why);
    if (detail.form) bump(day.unmodelledForms, detail.form);
    if (detail.setter) bump(day.setAtRunTime, detail.setter);
    if (detail.setter === 'from-substitution') {
      bump(day.substitutionPrograms, substitutionProgram(call.command));
    }
    stage('counting', () => {
      if (!nearProtected(call.command, launched)) day.unclearFarFromProtected += 1;
    });
  }
  stage('counting', () => {
    if (
      call.cwd !== undefined &&
      call.cwd !== call.launchCwd &&
      unclearWriteDetail(call.command, launched, { start: null })?.why === 'unclear-folder'
    ) {
      day.startFolderDiffers += 1;
    }
  });
}

/**
 * The shell calls in one transcript line, or none. Reads Claude Code's JSONL: an assistant
 * message whose content holds `tool_use` blocks for the shell tools.
 *
 * @param line - One line of a transcript.
 * @param launchCwd - The folder the session started in.
 */
export function callsInLine(line: string, launchCwd: string): RecordedCall[] {
  if (!line.includes('"tool_use"')) return [];
  let entry: {
    timestamp?: unknown;
    cwd?: unknown;
    message?: { content?: unknown };
  };
  try {
    entry = JSON.parse(line) as typeof entry;
  } catch {
    return [];
  }
  const content = Array.isArray(entry.message?.content) ? entry.message.content : [];
  const day = typeof entry.timestamp === 'string' ? entry.timestamp.slice(0, 10) : 'unknown';
  return content.flatMap((block: unknown) => {
    const use = block as { type?: unknown; name?: unknown; input?: { command?: unknown } };
    if (use.type !== 'tool_use' || typeof use.input?.command !== 'string') return [];
    if (use.name !== 'Bash' && use.name !== 'Monitor' && use.name !== 'PowerShell') return [];
    return [
      {
        day,
        tool: use.name,
        command: use.input.command,
        launchCwd,
        ...(typeof entry.cwd === 'string' ? { cwd: entry.cwd } : {}),
      },
    ];
  });
}

/** Sum a category record across days. */
function sumBy<K extends string>(
  records: Partial<Record<K, number>>[]
): Partial<Record<K, number>> {
  const out: Partial<Record<K, number>> = {};
  for (const record of records) {
    for (const [key, value] of Object.entries(record) as [K, number][]) {
      out[key] = (out[key] ?? 0) + value;
    }
  }
  return out;
}

/**
 * Both bars on a tally: Security's (refused writes nowhere near a protected path, about one a day
 * or less) and the architect's (everything refused, per day and as a share of writing calls).
 *
 * @param tally - Every day's counts.
 */
export function summarise(tally: DryRunTally) {
  const days = Object.values(tally);
  const sum = (pick: (day: DayTally) => number) => days.reduce((all, day) => all + pick(day), 0);
  const per = (n: number) => (days.length ? n / days.length : 0);
  const calls = sum((day) => day.calls);
  const writing = sum((day) => day.writing);
  const far = sum((day) => day.unclearFarFromProtected);
  const refusedTotal = sumBy(days.map((day) => day.refusedTotal));
  const total = Object.values(refusedTotal).reduce<number>((all, n) => all + (n ?? 0), 0);
  const listByEntry: Record<string, Partial<Record<ListToday, number>>> = {};
  for (const day of days) {
    for (const [entry, counts] of Object.entries(day.listByEntry)) {
      listByEntry[entry] = sumBy([listByEntry[entry] ?? {}, counts]);
    }
  }
  const farPerDay = per(far);
  const farShareOfWrites = writing ? far / writing : 0;
  return {
    days: days.length,
    calls,
    writing,
    refusedToday: sum((day) => day.refusedToday),
    // The architect's bar: everything refused with the rule on.
    refusedTotal: total,
    refusedTotalPerDay: per(total),
    refusedTotalShareOfWrites: writing ? total / writing : 0,
    refusedTotalByWhy: refusedTotal,
    // Security's bar: refused writes nowhere near a protected path.
    unclearFarFromProtected: far,
    farPerDay,
    farShareOfWrites,
    overThreshold: farPerDay > 1 || farShareOfWrites > 0.005,
    unclearByWhy: sumBy(days.map((day) => day.unclear)),
    unmodelledForms: sumBy(days.map((day) => day.unmodelledForms)),
    setAtRunTime: sumBy(days.map((day) => day.setAtRunTime)),
    substitutionPrograms: sumBy(days.map((day) => day.substitutionPrograms)),
    oldQualifierPattern: sumBy(days.map((day) => day.oldQualifierPattern)),
    measuredFromCallFolder: sum((day) => day.measuredFromCallFolder),
    listNewlyRefused: sum((day) => day.listNewlyRefused),
    listWritesByEntryPlace: Object.fromEntries(
      [...new Set(days.flatMap((day) => Object.keys(day.listByEntryPlace)))].map((entry) => [
        entry,
        sumBy(days.map((day) => day.listByEntryPlace[entry] ?? {})),
      ])
    ),
    listWritesByEntryWork: Object.fromEntries(
      [...new Set(days.flatMap((day) => Object.keys(day.listByEntryWork)))].map((entry) => [
        entry,
        sumBy(days.map((day) => day.listByEntryWork[entry] ?? {})),
      ])
    ),
    startFolderDiffers: sum((day) => day.startFolderDiffers),
    listWrites: sum((day) => day.listWrites),
    // Transcripts here are Claude Code's, so every list write is Claude Code's.
    listWritesRuntime: 'claude-code',
    listWritesByEntry: listByEntry,
    listWritesByWork: sumBy(days.map((day) => day.listByWork)),
    checkFailed: sumBy(days.map((day) => day.checkFailed)),
    slowerThanAnswerTimer: sum((day) => day.slowerThanAnswerTimer),
    powershell: sum((day) => day.powershell),
  };
}

/**
 * Where the first version's whole-command pattern for a zsh qualifier (`*(`, `?(` or `](`) would
 * have matched, by context and character only, or `undefined` when it wouldn't. Explains a count;
 * never part of a verdict.
 *
 * @param command - The command line.
 */
export function oldPatternContext(command: string): PatternContext | undefined {
  const match = /[*?\]](?=\([^)]*\))/.exec(command);
  if (!match) return undefined;
  const char = match[0] as '*' | '?' | ']';
  // A heredoc body starts on the line after its `<<WORD`.
  const heredoc = /<<-?\s*['"]?[A-Za-z_]/.exec(command);
  const bodyStart = heredoc ? command.indexOf('\n', heredoc.index) : -1;
  if (bodyStart !== -1 && match.index > bodyStart) return `heredoc-body/${char}`;
  let quote = '';
  for (let at = 0; at < match.index; at++) {
    const c = command[at];
    if (c === '\\' && quote !== "'") at += 1;
    else if (!quote && (c === "'" || c === '"')) quote = c;
    else if (c === quote) quote = '';
  }
  const where = quote === "'" ? 'single-quoted' : quote === '"' ? 'double-quoted' : 'unquoted';
  return `${where}/${char}`;
}

/** Programs a `NAME=$(…)` commonly runs, counted by name; any other counts as `other`. */
const NAMED_PROGRAMS = new Set([
  'git',
  'pwd',
  'dirname',
  'basename',
  'realpath',
  'readlink',
  'date',
  'mktemp',
  'cat',
  'ls',
  'find',
  'head',
  'tail',
  'jq',
  'node',
  'python',
  'python3',
  'echo',
  'printf',
  'which',
  'command',
  'gh',
  'pnpm',
  'npm',
  'grep',
  'sed',
  'awk',
  'cut',
  'tr',
  'wc',
  'sort',
  'uuidgen',
  'hostname',
]);

/**
 * The program the first `NAME=$(…)` in a command runs, by a fixed name or `other`: counts only.
 *
 * @param command - The command line.
 */
export function substitutionProgram(command: string): string {
  const program = /\b[A-Za-z_]\w*=["']?\$\(\s*([\w./-]+)/.exec(command)?.[1];
  const name = program?.split('/').pop() ?? '';
  return NAMED_PROGRAMS.has(name) ? name : 'other';
}
