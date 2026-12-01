/**
 * The desktop app's data folders, as a shell command's text names them (DOR-3613). Split from
 * `shell-check.ts`.
 *
 * @module services/runtimes/claude-code/shell-guard/desktop-data
 */
/**
 * A test of whether a command's text names one of the desktop app's data folders, in any case and
 * with any quoting or escaped spaces (DOR-3613), built from the folders as the app keeps them
 * (`Library/Application Support/DorkOS` and the rest), from the app-data folder down, so a command
 * that builds the rest some other way still matches. They hold the person's sign-in and nothing an
 * agent needs, so asking on a mere mention costs little.
 *
 * @param folders - The desktop app's data folders, below the home folder.
 */
export function desktopDataTest(folders: readonly string[]): (command: string) => boolean {
  const named = new RegExp(
    `(?:${[...new Set(folders.map((folder) => folder.replace(/^Library\//, '')))]
      .map((name) => name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|')})(?![a-z0-9_.-])`
  );
  return (command) =>
    named.test(
      command
        .replace(/\\ /g, ' ')
        .replace(/['"`]/g, '')
        .replace(/\\/g, '/')
        .replace(/\/+/g, '/')
        .toLowerCase()
    );
}
