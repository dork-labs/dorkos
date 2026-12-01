/**
 * The desktop app's data folders, as a shell command's text names them (DOR-3613). Split from
 * `shell-check.ts`.
 *
 * @module services/runtimes/claude-code/shell-guard/desktop-data
 */
import { DESKTOP_APP_DATA_FOLDERS } from '../../../core/protected-paths/protected-paths.js';

/**
 * The desktop app's data folders as a command's text names them, from the app-data folder down
 * (`Application Support/DorkOS`), so a command that builds the rest some other way still matches.
 */
const DESKTOP_FOLDER_TEXT = new RegExp(
  `(?:${[...new Set(DESKTOP_APP_DATA_FOLDERS.map((folder) => folder.replace(/^Library\//, '')))]
    .map((name) => name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')})(?![a-z0-9_.-])`
);

/**
 * Whether a command's text names one of the desktop app's data folders, in any case and with any
 * quoting or escaped spaces (DOR-3613). It holds the person's sign-in and nothing an agent needs,
 * so asking on a mere mention costs little, and it catches a command that reaches the folder in a
 * way the path reading misses.
 *
 * @param command - The command line.
 */
export function namesDesktopAppData(command: string): boolean {
  const text = command
    .replace(/\\ /g, ' ')
    .replace(/['"`]/g, '')
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .toLowerCase();
  return DESKTOP_FOLDER_TEXT.test(text);
}
