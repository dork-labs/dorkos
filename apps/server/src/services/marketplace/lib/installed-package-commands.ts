/**
 * The commands verified package installs put in a project folder (DOR-4440),
 * answered for the runtimes' package-command source, which startup wires from
 * here.
 *
 * A command crosses only when every check holds:
 *
 * - its install is recorded for exactly this project folder, at the landing
 *   slot the installer gives a package of that name, with a digest;
 * - its text is read from the snapshot of that digest and the snapshot still
 *   hashes to it, so an edited or planted file never crosses;
 * - the live install still hashes to the recorded digest, so an old snapshot
 *   cannot make a removed or edited install current;
 * - the folder's set of installs did not change while it was read.
 *
 * @module services/marketplace/lib/installed-package-commands
 */
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { PROJECT_PLUGINS_DIR, rewritePluginTokens } from '@dorkos/harness';
import { PackageNameSchema } from '@dorkos/marketplace';
import { installFolderDigest, readVerifiedInstallText } from './install-digest.js';
import { readProjectInstalls, type ProjectInstallRecord } from './project-install-index.js';

/** One verified command, as the runtimes' source answers it. */
export interface InstalledPackageCommand {
  packageName: string;
  command: string;
  text: string;
  revision: string;
}

/** What the source needs from outside the marketplace, handed in by startup. */
export interface InstalledPackageCommandDeps {
  /** DorkOS's data directory, where the install records live. */
  dorkHome: string;
  /**
   * The snapshot of an install at a digest (the extensions' snapshot store), or
   * `null` when the live folder no longer holds those files.
   */
  snapshot(installRoot: string, digest: string): Promise<string | null>;
}

/** A command file's name inside a package, or `undefined` for anything else. */
function commandName(relativePath: string): string | undefined {
  if (path.posix.dirname(relativePath) !== 'commands' || !relativePath.endsWith('.md'))
    return undefined;
  const name = path.posix.basename(relativePath).slice(0, -'.md'.length);
  return name && !/[\s\\]/u.test(name) ? name : undefined;
}

async function commandsForInstall(
  deps: InstalledPackageCommandDeps,
  record: ProjectInstallRecord,
  projectRoot: string
): Promise<InstalledPackageCommand[]> {
  const { installDigest } = record;
  if (!installDigest || !PackageNameSchema.safeParse(record.name).success) return [];
  const installRoot = await realpath(record.installRoot).catch(() => undefined);
  if (installRoot !== path.join(projectRoot, PROJECT_PLUGINS_DIR, record.name)) return [];
  // The recorded landing slot itself, as well as where it leads.
  if (
    path.resolve(record.installRoot) !==
    path.resolve(record.projectPath, PROJECT_PLUGINS_DIR, record.name)
  )
    return [];

  const snapshotRoot = await deps.snapshot(installRoot, installDigest);
  if (!snapshotRoot) return [];
  const files = await readVerifiedInstallText(
    snapshotRoot,
    installDigest,
    (rel) => commandName(rel) !== undefined
  );
  if (!files || files.size === 0) return [];
  const current = await installFolderDigest(record.installRoot);
  if (current.kind !== 'digest' || current.digest !== installDigest) return [];

  const commands: InstalledPackageCommand[] = [];
  for (const [relativePath, content] of files) {
    const command = commandName(relativePath);
    if (!command) continue;
    commands.push({
      packageName: record.name,
      command,
      text: rewritePluginTokens(content, snapshotRoot),
      revision: installDigest,
    });
  }
  return commands;
}

async function projectInstalls(dorkHome: string, projectRoot: string) {
  const matched: ProjectInstallRecord[] = [];
  for (const record of await readProjectInstalls(dorkHome)) {
    if (!record.installDigest) continue;
    const project = await realpath(record.projectPath).catch(() => undefined);
    if (project === projectRoot) matched.push(record);
  }
  return matched;
}

/** Stable comparison of the exact recorded slot and installed revision. */
function installKey(record: ProjectInstallRecord): string {
  return JSON.stringify([
    record.projectPath,
    record.installRoot,
    record.name,
    record.installDigest,
  ]);
}

/**
 * The verified commands installed in one project folder. The install records
 * are read again each time, and a set that changed during the read answers
 * none.
 *
 * @param deps - The data directory and the snapshot store.
 * @param projectRoot - The project folder, as its real path.
 */
export async function installedPackageCommands(
  deps: InstalledPackageCommandDeps,
  projectRoot: string
): Promise<InstalledPackageCommand[]> {
  const installs = await projectInstalls(deps.dorkHome, projectRoot);
  const seen = new Set<string>();
  const commands: InstalledPackageCommand[] = [];
  for (const record of installs) {
    const key = installKey(record);
    if (seen.has(key)) continue;
    seen.add(key);
    commands.push(...(await commandsForInstall(deps, record, projectRoot)));
  }
  const current = new Set((await projectInstalls(deps.dorkHome, projectRoot)).map(installKey));
  if (current.size !== seen.size || [...seen].some((key) => !current.has(key))) return [];
  return commands;
}
