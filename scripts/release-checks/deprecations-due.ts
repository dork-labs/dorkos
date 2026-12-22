/**
 * List the `@deprecated since 0.x, remove in 0.y` markers that fall due at a release version.
 *
 * WHY THIS EXISTS (DOR-5744). The lint rule `dorkos/deprecated-removal` turns a marker into an
 * error once the repo's VERSION reaches its removal version. VERSION moves on `main` only when
 * the release's back-merge lands, after the release is already on npm, so a marker due at the
 * new version turned the back-merge red with nothing left to undo (v0.155.0, v0.157.0). The
 * daily release's `plan` job runs main's copy of this file on the release point's checkout,
 * read as data, and refuses the cut when a marker is due at the version it plans.
 *
 * THE SAME READING AS THE RULE. The tag pattern, the schedule pattern and the comparison come
 * from `packages/eslint-config/rules/deprecation-schedule.js`, which the rule imports too. Only
 * finding the comments differs: ESLint parses the file, and this scans it, skipping strings,
 * template text, regular expressions and line comments, so a marker in a test fixture's string
 * is not a marker. `__tests__/deprecations-due.test.ts` holds the two to the same verdicts.
 * Files: every tracked `.js`, `.jsx`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.mts` and `.cts` file.
 *
 * Output, one line each, sorted: `due <file>:<line> remove in <v>` for a marker due at the
 * version, and with `--ahead N`, `soon <file>:<line> remove in <v>` for one due within the next
 * N minor versions. Exit 0: none due. Exit 1: some due. Exit 2: a bad argument, or the
 * checkout could not be read; a check that cannot read never passes.
 *
 * Usage: `node scripts/release-checks/deprecations-due.ts --dir <checkout> --version X.Y.Z [--ahead N]`
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  compareVersions,
  deprecatedTags,
  isDue,
  parseVersion,
  readSchedule,
} from '../../packages/eslint-config/rules/deprecation-schedule.js';

/** The file kinds ESLint lints in this repo. */
const SOURCE_GLOBS = ['*.js', '*.jsx', '*.mjs', '*.cjs', '*.ts', '*.tsx', '*.mts', '*.cts'];

/** One `@deprecated` tag with a valid schedule. */
interface Marker {
  /** The 1-based line of `@deprecated`, as ESLint counts lines. */
  line: number;
  /** The removal version as written, e.g. `0.157`. */
  removalText: string;
  /** The parsed removal version. */
  removal: number[];
}

/** One marker in a file, judged at a version. */
interface Finding extends Marker {
  /** The file, relative to the checkout. */
  file: string;
  /** `due` at the version, or `soon` within the look-ahead. */
  kind: 'due' | 'soon';
}

const KEYWORDS_BEFORE_REGEX = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'case',
  'do',
  'else',
  'yield',
  'await',
]);

/**
 * Every block comment in JS or TS source, with strings, template text, regular expressions
 * and line comments skipped. A `/` starts a regular expression after an operator, an opening
 * bracket, a comma, a semicolon, a keyword such as `return`, or at the start of the file.
 *
 * @param text - The file's text.
 * @returns Each comment's start offset and value (the text between its delimiters).
 */
function blockComments(text: string): { start: number; value: string }[] {
  const comments: { start: number; value: string }[] = [];
  // One entry per open `${`: how many `{` are open inside it.
  const templates: number[] = [];
  let last = ''; // the last significant character, or `a` after an operand
  let word = '';
  let i = 0;

  const scanTemplate = (from: number): number => {
    let j = from;
    while (j < text.length) {
      const c = text[j];
      if (c === '\\') j += 2;
      else if (c === '`') return j + 1;
      else if (c === '$' && text[j + 1] === '{') {
        templates.push(0);
        return j + 2;
      } else j++;
    }
    return j;
  };

  while (i < text.length) {
    const c = text[i] ?? '';
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      const end = text.indexOf('\n', i);
      i = end === -1 ? text.length : end;
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end;
      comments.push({ start: i, value: text.slice(i + 2, stop) });
      i = end === -1 ? text.length : end + 2;
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      i = j + 1;
      last = 'a';
      word = '';
    } else if (c === '`') {
      i = scanTemplate(i + 1);
      last = 'a';
      word = '';
    } else if (c === '{') {
      if (templates.length > 0) templates[templates.length - 1]! += 1;
      last = c;
      word = '';
      i++;
    } else if (c === '}') {
      if (templates.length > 0 && templates[templates.length - 1] === 0) {
        templates.pop();
        i = scanTemplate(i + 1);
        last = 'a';
      } else {
        if (templates.length > 0) templates[templates.length - 1]! -= 1;
        last = c;
        i++;
      }
      word = '';
    } else if (c === '/') {
      const regex =
        last === '' || '(,=:[!&|?{;+-*%<>~^'.includes(last) || KEYWORDS_BEFORE_REGEX.has(word);
      if (regex) {
        let j = i + 1;
        let inClass = false;
        while (j < text.length && text[j] !== '\n') {
          const r = text[j];
          if (r === '\\') j++;
          else if (r === '[') inClass = true;
          else if (r === ']') inClass = false;
          else if (r === '/' && !inClass) break;
          j++;
        }
        j++;
        while (j < text.length && /[a-z]/i.test(text[j] ?? '')) j++;
        i = j;
        last = 'a';
      } else {
        last = c;
        i++;
      }
      word = '';
    } else if (/[\w$]/.test(c)) {
      let j = i;
      while (j < text.length && /[\w$]/.test(text[j] ?? '')) j++;
      word = text.slice(i, j);
      last = KEYWORDS_BEFORE_REGEX.has(word) ? '=' : 'a';
      i = j;
    } else {
      if (!/\s/.test(c)) {
        last = c;
        word = '';
      }
      i++;
    }
  }
  return comments;
}

/** ESLint's line breaks: CRLF, CR, LF, and the two Unicode separators. */
const LINE_BREAK = /\r\n|[\r\n\u2028\u2029]/g;

/**
 * Every `@deprecated` tag with a valid schedule in a file, read as the lint rule reads it: in
 * JSDoc block comments only. Tags with no valid schedule are the rule's other error and are
 * left out.
 *
 * @param text - The file's text.
 * @returns Each marker with its line.
 */
export function findMarkers(text: string): Marker[] {
  const markers: Marker[] = [];
  for (const comment of blockComments(text)) {
    if (!comment.value.startsWith('*')) continue;
    for (const tag of deprecatedTags(comment.value)) {
      const schedule = readSchedule(tag[1] ?? '');
      if (!schedule) continue;
      const offset = comment.start + 2 + (tag.index ?? 0) + tag[0].indexOf('@deprecated');
      const line = (text.slice(0, offset).match(LINE_BREAK)?.length ?? 0) + 1;
      markers.push({ line, removalText: schedule.removalText, removal: schedule.removal });
    }
  }
  return markers;
}

/**
 * Judge one marker at a version: `due` when the rule would call it an error there, `soon`
 * when it falls due within the next `ahead` minor versions, otherwise null.
 *
 * @param current - The parsed release version.
 * @param removal - The marker's parsed removal version.
 * @param ahead - How many minor versions to look ahead.
 * @returns The verdict.
 */
export function judge(current: number[], removal: number[], ahead: number): 'due' | 'soon' | null {
  if (isDue(current, removal)) return 'due';
  const horizon = [current[0] ?? 0, (current[1] ?? 0) + ahead + 1, 0];
  return ahead > 0 && compareVersions(removal, horizon) < 0 ? 'soon' : null;
}

/**
 * The markers in a checkout that are due at `version`, or due within `ahead` minor versions.
 * Reads the checkout as data with `git grep`; nothing in it runs.
 *
 * @param dir - The checkout.
 * @param version - The release version, X.Y.Z.
 * @param ahead - How many minor versions to look ahead.
 * @returns The findings, sorted by kind, then file, then line.
 */
function scan(dir: string, version: string, ahead: number): Finding[] {
  const current = parseVersion(version);
  if (!current) throw new Error(`not a version: ${version}`);
  let listed: string;
  try {
    listed = execFileSync(
      'git',
      ['-C', dir, 'grep', '-l', '-z', '-I', '-F', '-e', '@deprecated', '--', ...SOURCE_GLOBS],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }
    );
  } catch (error) {
    // git grep exits 1 when nothing matches, and that is the only failure that means "none".
    if ((error as { status?: number }).status === 1) return [];
    throw error;
  }
  const findings: Finding[] = [];
  for (const file of listed.split('\0').filter(Boolean)) {
    for (const marker of findMarkers(readFileSync(join(dir, file), 'utf8'))) {
      const kind = judge(current, marker.removal, ahead);
      if (kind) findings.push({ ...marker, file, kind });
    }
  }
  return findings.sort(
    (a, b) =>
      a.kind.localeCompare(b.kind) ||
      (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
      a.line - b.line
  );
}

/**
 * The command line. Prints one line per finding; returns 1 when any is due, 0 when none is,
 * and 2 for a bad argument or a checkout it could not read.
 *
 * @param argv - The arguments after the script.
 * @param out - Where the lines go.
 * @returns The exit code.
 */
export function cli(
  argv: readonly string[],
  out: { log: (text: string) => void; error: (text: string) => void } = console
): 0 | 1 | 2 {
  let findings: Finding[];
  try {
    const { values } = parseArgs({
      args: [...argv],
      options: {
        dir: { type: 'string' },
        version: { type: 'string' },
        ahead: { type: 'string', default: '0' },
      },
      strict: true,
      allowPositionals: false,
    });
    const ahead = Number(values.ahead);
    if (
      !values.dir ||
      !values.version ||
      !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(values.version)
    )
      throw new Error('--dir <checkout> and --version X.Y.Z are required');
    if (!Number.isSafeInteger(ahead) || ahead < 0) throw new Error('--ahead is a whole number');
    findings = scan(values.dir, values.version, ahead);
  } catch (error) {
    out.error(`Could not check the deprecation markers: ${(error as Error).message}`);
    return 2;
  }
  for (const f of findings) out.log(`${f.kind} ${f.file}:${f.line} remove in ${f.removalText}`);
  return findings.some((f) => f.kind === 'due') ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  process.exitCode = cli(process.argv.slice(2));
