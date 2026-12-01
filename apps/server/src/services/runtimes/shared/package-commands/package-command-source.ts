/**
 * The installed package commands a project folder holds, as a runtime may read
 * them (DOR-4440): answers, never tools. Each command arrives with its package,
 * its name and its text already checked against the install's recorded digest;
 * text that fails the check never crosses. A runtime sees no path into the
 * install store and no digest function.
 *
 * Startup wires the source from the marketplace's install records and the
 * extensions' snapshot store. Unwired, as on an agent computer today, every
 * folder answers no commands.
 *
 * Shared by every runtime, so Codex or Doe reach the same answers rather than
 * a second copy.
 *
 * @module services/runtimes/shared/package-commands/package-command-source
 */

/** One command a verified install puts in a project folder. */
export interface VerifiedPackageCommand {
  /** The package's name, as its install records it. */
  readonly packageName: string;
  /** The command's own name inside the package (`commands/<name>.md`). */
  readonly command: string;
  /** The command file's text, checked against the install's digest, its package tokens resolved. */
  readonly text: string;
  /** An opaque name for the exact installed revision; it changes whenever the install does. */
  readonly revision: string;
}

/** What answers which verified package commands a project folder holds. */
export interface PackageCommandSource {
  /**
   * The verified commands installed in one project folder, or none when the
   * folder's installs cannot be read or changed while they were read.
   *
   * @param projectRoot - The project folder, as its real path.
   */
  commandsIn(projectRoot: string): Promise<readonly VerifiedPackageCommand[]>;
}

let source: PackageCommandSource | undefined;

/**
 * Wire the source every runtime reads, or take it away.
 *
 * @param next - The source startup builds, or `undefined`.
 */
export function setPackageCommandSource(next: PackageCommandSource | undefined): void {
  source = next;
}

/**
 * The verified package commands in a project folder; none when nothing is wired.
 *
 * @param projectRoot - The project folder, as its real path.
 */
export async function verifiedPackageCommands(
  projectRoot: string
): Promise<readonly VerifiedPackageCommand[]> {
  if (!source) return [];
  try {
    return await source.commandsIn(projectRoot);
  } catch {
    return [];
  }
}
