/**
 * Whether a script an interpreter runs writes files, so the paths it names count as written
 * (DOR-3300). Without a writing call, a named path is only a mention. Split from `shell-check.ts`.
 *
 * @module services/runtimes/claude-code/shell-guard/script-writes
 */

/**
 * Calls in a script that write files. Named narrowly: a hard refusal has no way past it, and
 * `.replace(` or `stdout.write(` writes no file.
 */
const SCRIPT_WRITES =
  /(?<!stdout|stderr)\.write\(|\b(write_text|write_bytes|writeFile\w*|appendFile\w*|copyFile\w*|unlink\w*|rename\w*|rmdir\w*|rmSync|rmtree|mkdir\w*|truncate\w*|symlink\w*|os\.remove|fs\.rm|shutil\.\w+)\b|\bopen\s*\([^)]*['"][rbt]*[wax+][rwaxbt+]*['"]/;

/**
 * Calls that open a database, which can then change it (DOR-5469): Python's `sqlite3.connect`,
 * `new Database(…)` and `DatabaseSync(…)`, and in Node any load of a sqlite library, since the
 * script may call its database class by any name.
 */
const DATABASE_OPENS =
  /\bsqlite3\.(?:connect|open|Database)\s*\(|\bnew\s+(?:\w+\.)*Database(?:Sync)?\s*\(|\b(?:require\s*\(\s*|from\s+|import\s*\(\s*)['"](?:better-sqlite3|sqlite3|node:sqlite|bun:sqlite)['"]/;

/**
 * Python's one open that can't change the file: a `file:` URI with `mode=ro`, opened with
 * `uri=True`. Taken out before {@link DATABASE_OPENS} looks.
 */
const READ_ONLY_CONNECT =
  /\bsqlite3\.connect\s*\(\s*(['"])file:[^'"]*[?&]mode=ro(?:&[^'"]*)?\1\s*,[^)]*\buri\s*=\s*True\b[^)]*\)/g;

/**
 * Whether a script writes files: a writing call, or a database open other than a read-only one.
 *
 * @param script - The script's text.
 */
export function scriptWrites(script: string): boolean {
  if (SCRIPT_WRITES.test(script)) return true;
  return DATABASE_OPENS.test(script.replace(READ_ONLY_CONNECT, ''));
}

/** `sqlite3` options that take the next word as their value, so it isn't the database. */
const SQLITE_VALUE_OPTIONS = new Set([
  '-cmd',
  '-init',
  '-separator',
  '-newline',
  '-nullvalue',
  '-vfs',
  '-mmap',
  '-lookaside',
  '-pagecache',
  '-heap',
  '-maxsize',
]);

/**
 * The database a `sqlite3` call opens, and whether it opens it only to read (DOR-5469, Security).
 * It reads only with `-safe` and either `-readonly` or a `file:` URI with `mode=ro`: without
 * `-safe`, the SQL text can write files or run programs through dot commands, `ATTACH` or
 * `load_extension`, where the guard can't see. A `file:` URI is read as the path it names.
 *
 * @param args - The words after `sqlite3`.
 */
export function sqliteOpen(
  args: readonly string[]
): { database: string; reads: boolean } | undefined {
  let database: string | undefined;
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!;
    if (SQLITE_VALUE_OPTIONS.has(arg.replace(/^--/, '-'))) at += 1;
    else if (!arg.startsWith('-')) {
      database = arg;
      break;
    }
  }
  if (database === undefined) return undefined;
  const flags = new Set(
    args.filter((arg) => arg.startsWith('-')).map((arg) => arg.replace(/^--/, '-'))
  );
  const uri = /^file:/i.test(database);
  const readOnly = flags.has('-readonly') || (uri && /[?&]mode=ro(?:&|$)/.test(database));
  const named = uri
    ? decodeURIComponent(
        database.replace(/^file:(?:\/\/localhost(?=\/)|\/\/(?=\/))?/i, '').split('?')[0]!
      )
    : database;
  return { database: named, reads: flags.has('-safe') && readOnly };
}
