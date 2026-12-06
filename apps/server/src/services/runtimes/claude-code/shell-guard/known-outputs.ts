/**
 * The `$(…)` forms the shell reader reads without running them, and the stand-ins it puts in
 * their place (DOR-5469):
 *
 * - `date` with a {@link DATE_FORMAT} last, after only short options that print: `-u`, `-j`, and
 *   `-d`, `-r`, `-v` with their values. A long option (macOS's `date` has none, so `--utc` prints
 *   nothing there), an option after the format, `-s` and a bare time are not read. A digit stands
 *   in; `-d`, `-r`, `-v` and `-j` can fail and print nothing, so an empty output stands in too.
 * - `mktemp`, by the folder it writes in: its template's own folder (the working one for a bare
 *   name), `-p`/`--tmpdir=`'s folder, or the temp folder. The random letters of a name it makes
 *   outside the temp folder stand in as {@link MADE_NAME}. A failed `mktemp` prints nothing, so an
 *   empty output stands in as well.
 * - `basename` of one plain argument, by its real output.
 *
 * An argument is never an option: one that starts with `-`, written or once its names are filled
 * in, is not read. Whether the command shadows a program, and whether the names in an argument
 * are exact and plain, is the reader's to judge (`word-exactness.ts`).
 *
 * @module services/runtimes/claude-code/shell-guard/known-outputs
 */

/**
 * The `date` formats whose output can't steer a path: one `+FMT` of these codes and `-_:` only,
 * at least one code, no widths or `E`/`O` forms. Their output is digits, `:`, `+` and `-`, never
 * a `/`, a `.`, a space or a letter.
 */
const DATE_FORMAT = String.raw`(?<quote>['"]?)\+(?=[^'"\s)]*%)(?:%[YCyGgmdjHMSsuwUWVFTRz%]|[-_:])+\k<quote>`;

/** The value of a `date` option: one quoted or plain word, with no `$`, backtick or backslash. */
const DATE_VALUE = String.raw`'[^']*'|"[^"$\x60\\]*"|[^\s)'"\x60$\\;&|<>]+`;

/** A `date` option that only changes which time it prints, in the short form both platforms take. */
const DATE_OPTION = String.raw` (?:-u|-j|-[drv] (?:${DATE_VALUE})|-v[-+=]?\w+)`;

/** A name in a word: `$NAME` or `${NAME}`. */
const PLAIN_NAME = String.raw`\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})`;

/**
 * One argument read with its names: double-quoted text and names, or path characters and names.
 * Never an option (no `-` first, quoted or not), a `~`, a glob, a backslash or a `$(…)`.
 */
const PLAIN_ARG = String.raw`"(?!-)(?:[^"\\$\x60]|${PLAIN_NAME})+"|(?:[\w./+@%,:=]|${PLAIN_NAME})(?:[\w./+@%,:=-]|${PLAIN_NAME})*`;

/** A `mktemp` option this reads: the folder ones take a {@link PLAIN_ARG}. */
const MKTEMP_OPTION = String.raw` (?:-[dqut]|--directory|--quiet|--dry-run|-p (?:${PLAIN_ARG})|--tmpdir(?:=(?:${PLAIN_ARG}))?)`;

/** A `$(…)` whose output this reads without running it; see the module's list. */
export const KNOWN_OUTPUT = new RegExp(
  String.raw`\$\((?:(?<mktemp>mktemp(?:${MKTEMP_OPTION})*(?: (?:${PLAIN_ARG}))?)|(?<date>(?:/bin/)?date(?:${DATE_OPTION})* ${DATE_FORMAT})|basename (?<base>${PLAIN_ARG}))\)`,
  'y'
);

/**
 * A value a `basename` or `mktemp` argument's name may hold and still be read: path characters
 * only, never a `-` first. Anything else could be an option once filled in, or, for a loop's
 * value, change where the `$(…)` ends.
 */
export const PLAIN_VALUE = /^(?!-)[\w./+@%,:=-]*$/;

/**
 * What stands in for each random letter of a name `mktemp` makes outside the temp folder. The
 * letters can spell any name, so a write there is judged as a write to the whole folder.
 */
export const MADE_NAME = '\uE001';

/** The groups a {@link KNOWN_OUTPUT} match has. */
export interface KnownOutputGroups {
  mktemp?: string;
  date?: string;
  base?: string;
}

/**
 * A `date` that can fail and print nothing: one given a time to read, or `-j`, which GNU's
 * `date` doesn't have.
 */
const DATE_CAN_FAIL = /\s-[drvj]/;

/** The most stand-in spellings one word opens into before it counts as too much to check. */
const MAX_STAND_INS = 16;

/**
 * The words of a matched `mktemp`, quotes removed as the shell removes them: options and the
 * template. A quoted part may sit inside a word (`--tmpdir="$D"`); no `'` or `\` gets this far.
 */
function mktempWords(text: string): string[] {
  return [...text.slice('mktemp'.length).matchAll(/(?:"[^"]*"|[^\s"])+/g)].map((found) =>
    found[0].replaceAll('"', '')
  );
}

/** Whether a name's last part has three or more `X`s with something other than `X` after them. */
function lettersBeforeSuffix(name: string): boolean {
  return /XXX+[^X/]+$/.test(name.slice(name.lastIndexOf('/') + 1));
}

/** The `mktemp` options that only change what it makes, not where. */
const MKTEMP_FLAGS = new Set(['-d', '-q', '-u', '--directory', '--quiet', '--dry-run']);

/**
 * Where a matched `mktemp` writes, before names are filled in: `temp` when in the temp folder,
 * the folder and file name otherwise, or `null` when the platforms read it differently (`-t`
 * with a folder, or a template with a `/` under one) or a word is an option this doesn't take.
 *
 * With no template, GNU's `mktemp` writes in `TMPDIR` (or `-p`'s folder) and macOS's in its own
 * per-user temp folder. This reads the first, which only refuses more on macOS: nothing there
 * is protected.
 *
 * @param text - The matched `mktemp …`.
 */
export function mktempPlace(text: string): { temp: boolean; folder?: string; name: string } | null {
  let folder: string | undefined;
  let template: string | undefined;
  let named = false;
  let tempFlag = false;
  const words = mktempWords(text);
  for (let at = 0; at < words.length; at++) {
    const word = words[at]!;
    if (word === '-t') named = true;
    else if (word === '-p') folder = words[++at];
    else if (word === '--tmpdir') tempFlag = true;
    else if (word.startsWith('--tmpdir=')) folder = word.slice('--tmpdir='.length);
    else if (!word.startsWith('-')) template = word;
    else if (!MKTEMP_FLAGS.has(word)) return null;
  }
  const name = template ?? 'tmp.XXXXXXXXXX';
  // GNU's `mktemp` also fills in letters that a suffix follows (`XXXXXX.json`); BSD's doesn't.
  if (lettersBeforeSuffix(name)) return null;
  if (named) {
    // `-t`: a name in the temp folder on both GNU and BSD, unless a folder is named as well.
    return folder !== undefined || tempFlag || !template || template.includes('/')
      ? null
      : { temp: true, name };
  }
  if (folder !== undefined || tempFlag) {
    // A bare `--tmpdir` and a named folder together: which one wins depends on their order.
    if (name.includes('/') || (folder !== undefined && tempFlag)) return null;
    return { temp: tempFlag, ...(folder !== undefined ? { folder } : {}), name };
  }
  // A template is where it is written, from the working folder; none is the temp folder.
  return template === undefined ? { temp: true, name } : { temp: false, name: template };
}

/**
 * Put stand-ins for every {@link KNOWN_OUTPUT} in a word, as every spelling it can have: a digit
 * for `date`, the file `mktemp` names, the real output of `basename`, and an empty output for a
 * `date` or `mktemp` that can fail. `null` when an argument's value can't be put in.
 *
 * @param word - A word.
 * @param tempFolder - The temp folder `mktemp` uses.
 * @param expand - An argument's value, its names filled in; `null` when unknown.
 */
export function withKnownOutputs(
  word: string,
  tempFolder: string,
  expand: (text: string) => string | null
): string[] | null {
  if (!word.includes('$(')) return [word];
  const every = new RegExp(KNOWN_OUTPUT.source, 'g');
  let spellings = [''];
  let from = 0;
  for (const found of word.matchAll(every)) {
    const outputs = standIns(found.groups as KnownOutputGroups, found[0], tempFolder, expand);
    if (outputs === null) return null;
    const before = word.slice(from, found.index);
    spellings = spellings.flatMap((start) => outputs.map((output) => start + before + output));
    if (spellings.length > MAX_STAND_INS) return null;
    from = found.index + found[0].length;
  }
  return spellings.map((start) => start + word.slice(from));
}

/** Every output one matched known `$(…)` can give, or `null` when one can't be put in. */
function standIns(
  groups: KnownOutputGroups,
  whole: string,
  tempFolder: string,
  expand: (text: string) => string | null
): string[] | null {
  if (groups.base !== undefined) {
    const name = basenameOf(expand(groups.base.replace(/^"(.*)"$/s, '$1')));
    return name === null ? null : [name];
  }
  if (groups.date !== undefined) return DATE_CAN_FAIL.test(whole) ? ['0', ''] : ['0'];
  const place = mktempPlace(groups.mktemp ?? 'mktemp');
  if (place === null) return null;
  const folder = place.temp ? tempFolder : place.folder === undefined ? '' : expand(place.folder);
  let name = expand(place.name);
  if (folder === null || name === null || !onePath(folder) || !onePath(name)) return null;
  if (lettersBeforeSuffix(name)) return null;
  // An empty `-p` or `--tmpdir=` folder is the temp folder on both platforms, not this one.
  if (place.folder !== undefined && !folder) return null;
  if (!place.temp) name = name.replace(/X+$/, (letters) => MADE_NAME.repeat(letters.length));
  return [folder ? `${folder.replace(/\/+$/, '')}/${name}` : name, ''];
}

/**
 * Whether a value is printed as one path a word keeps: no `$` left, no space, no wildcard, and
 * not an option.
 */
function onePath(value: string): boolean {
  return !/[\s*?[$]/.test(value) && !value.startsWith('-');
}

/**
 * What `basename` prints for one argument, or `null` when the value isn't one known argument:
 * empty (its output differs by platform), still holding a `$` (a name not known here), holding
 * a space or a wildcard (an unquoted one splits or opens into more arguments), or an option.
 *
 * @param value - The argument, names filled in.
 */
function basenameOf(value: string | null): string | null {
  if (!value || !onePath(value)) return null;
  const trimmed = value.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed.slice(trimmed.lastIndexOf('/') + 1);
}
