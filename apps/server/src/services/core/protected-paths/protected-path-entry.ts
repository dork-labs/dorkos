/**
 * The shape of a protected-path entry, and the helpers both the read lists
 * (`protected-paths.ts`) and the write lists (`protected-write-paths.ts`) build
 * their entries with. A separate module so neither list imports the other's.
 *
 * @module services/core/protected-paths/protected-path-entry
 */

/**
 * Where a protected path is measured from:
 *
 * - `data`: DorkOS's data folder (`~/.dork` by default).
 * - `account`: a Claude Code account folder (`CLAUDE_CONFIG_DIR`), the launch's
 *   own and every other one DorkOS knows of.
 * - `home`: the person's home folder.
 * - `anywhere`: at any depth, wherever it sits on the machine.
 * - `agent-folder`: at any depth inside the agent's own folder and the turn's
 *   working folder.
 * - `agent-home`: inside each agent home in the data folder's `agents/`.
 */
export type ProtectedRoot =
  'data' | 'account' | 'home' | 'anywhere' | 'agent-folder' | 'agent-home';

/** One path an agent's file tools are kept off. */
export interface ProtectedPath {
  /** Where {@link ProtectedPath.path} is measured from. */
  readonly root: ProtectedRoot;
  /** The path relative to its root, `/`-separated; `*` matches within a name. */
  readonly path: string;
  /** One file (or every file the name's `*` matches), or a folder and all under it. */
  readonly kind: 'file' | 'folder';
  /**
   * What is refused: `read` keeps a secret from being read (writes to it are a
   * separate entry, if any), `write` keeps a file that grants power from being
   * changed.
   */
  readonly deny: 'read' | 'write';
  /**
   * Refused only on a turn below Full. A browser sign-in store is one (DOR-4136): a
   * Full agent may save a sign-in, as a person can, and the PM and Security
   * left that call to DOR-4102. Absent means refused at every level.
   */
  readonly belowFull?: true;
}

/**
 * Build a group of entries that share a root and what they deny.
 *
 * @param root - Where every entry's path is measured from.
 * @param deny - What every entry refuses.
 * @param entries - Each entry's path and kind.
 */
export function group(
  root: ProtectedRoot,
  deny: ProtectedPath['deny'],
  entries: readonly (readonly [path: string, kind: ProtectedPath['kind']])[]
): readonly ProtectedPath[] {
  return entries.map(([entryPath, kind]) => ({ root, path: entryPath, kind, deny }));
}

/**
 * The same entries, refused only below Full ({@link ProtectedPath.belowFull}).
 *
 * @param entries - The entries to mark.
 */
export function belowFull(entries: readonly ProtectedPath[]): readonly ProtectedPath[] {
  return entries.map((entry) => ({ ...entry, belowFull: true }));
}

/**
 * Where the desktop app keeps its data, relative to the home folder. Electron's
 * `userData` is `<app data>/<app name>`, and the app name is the product name
 * `DorkOS` in a packaged build and the package name `@dorkos/desktop` in a
 * development one (`apps/desktop`, run with no `--user-data-dir`). The app data
 * folder is `Library/Application Support` on macOS, `AppData/Roaming` on
 * Windows and `.config` on Linux.
 */
export const DESKTOP_APP_DATA_FOLDERS = ['DorkOS', '@dorkos/desktop'].flatMap((name) => [
  `Library/Application Support/${name}`,
  `AppData/Roaming/${name}`,
  `.config/${name}`,
]);
