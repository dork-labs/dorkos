/**
 * The paths inside an install root that are DorkOS's own runtime state, not
 * package content, and the two refusals the package hash raises (DOR-2306).
 *
 * Kernel (C23b part 2b): both sides read these, so they live here, beside neither. They are pure: constants, a
 * string test and two error classes, with no file read and no space data. The
 * hashing that reads a package's files is the computer's
 * (`apps/server/src/services/workspace/package-hash.ts`), which the space asks
 * through its port (`marketplace/lib/content-hash.ts`).
 *
 * @module shared/package-runtime-state
 */

/**
 * Paths inside an install root that DorkOS writes after the package lands:
 * the package's saved data and secrets, and the install records. Root-relative
 * POSIX paths; a directory covers everything under it.
 */
export const RUNTIME_STATE_PATHS: readonly string[] = [
  '.dork/data',
  '.dork/secrets.json',
  '.dork/install-metadata.json',
  '.dork/installed-files.json',
  '.dork/uninstalled-agent.json',
  // Folders an update or uninstall saved aside (DOR-2340).
  '.dork/saved',
];

/**
 * Whether a root-relative POSIX path is DorkOS's runtime state rather than
 * package content ({@link RUNTIME_STATE_PATHS}).
 *
 * @param posixPath - A root-relative POSIX path.
 */
export function isRuntimeStatePath(posixPath: string): boolean {
  return RUNTIME_STATE_PATHS.some(
    (prefix) => posixPath === prefix || posixPath.startsWith(`${prefix}/`)
  );
}

/** Thrown when a tree holds something whose bytes cannot be pinned. */
export class TreeUnhashableError extends Error {
  /**
   * Build the error.
   *
   * @param entry - The root-relative path that could not be hashed.
   * @param why - Plain words for why.
   */
  constructor(
    public readonly entry: string,
    why: string
  ) {
    super(`${entry} ${why}`);
    this.name = 'TreeUnhashableError';
  }
}

/** Thrown when a staged package ships a path DorkOS keeps for itself. */
export class ShipsRuntimeStateError extends Error {
  /**
   * Build the error.
   *
   * @param entry - The runtime-state path the package ships.
   */
  constructor(public readonly entry: string) {
    super(
      `The package ships ${entry}, which is where DorkOS keeps your settings, secrets and ` +
        'install records for it. DorkOS will not install it: files there are never checked, ' +
        'so a package could hide code or a false install record in them.'
    );
    this.name = 'ShipsRuntimeStateError';
  }
}
