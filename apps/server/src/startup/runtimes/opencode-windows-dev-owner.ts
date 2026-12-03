/** Source checkout builds of the Windows OpenCode sidecar owner. */
import { lstat, mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  resolveWindowsSidecarOwner,
  windowsSidecarOwnerFiles,
  type WindowsOwnerArchitecture,
} from '../../services/runtimes/opencode/sidecar-owner/windows-resource.js';

const sourceEntry =
  /\/apps\/server\/(?:src\/startup\/runtimes\/opencode-sidecar\.ts|dist\/startup\/runtimes\/opencode-sidecar\.js)$/i;
const builds = new Map<string, Promise<{ moduleUrl: string; manifestSha256: string }>>();

interface OwnerBuilder {
  buildWindowsOpenCodeOwner(options: {
    architecture: WindowsOwnerArchitecture;
    scratchRoot: string;
  }): Promise<{ artifact: Buffer; receipt: Buffer; receiptSha256: string }>;
}

async function physicalDirectory(directory: string): Promise<string> {
  try {
    await mkdir(directory, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  if (!(await lstat(directory)).isDirectory() || relative(directory, await realpath(directory)))
    throw new Error('OpenCode owner cache must be a local directory inside the data folder');
  return directory;
}

async function buildToCache(
  builderUrl: URL,
  directory: string,
  architecture: WindowsOwnerArchitecture
) {
  const names = windowsSidecarOwnerFiles(architecture);
  const scratch = join(directory, '.building');
  // Startup already owns this data directory. A new process can retire the one
  // staging directory from an interrupted build before starting its own.
  await rm(scratch, { recursive: true, force: true });
  await mkdir(scratch, { mode: 0o700 });
  try {
    const { buildWindowsOpenCodeOwner }: OwnerBuilder = await import(builderUrl.href);
    const { artifact, receipt, receiptSha256 } = await buildWindowsOpenCodeOwner({
      architecture,
      scratchRoot: scratch,
    });
    const write = { flag: 'wx', mode: 0o600 };
    await writeFile(join(scratch, names.image), artifact, write);
    await writeFile(join(scratch, names.receipt), receipt, write);
    await resolveWindowsSidecarOwner({
      moduleUrl: pathToFileURL(join(scratch, 'server.js')).href,
      architecture,
      manifestSha256: receiptSha256,
    });
    await rename(join(scratch, names.image), join(directory, names.image));
    await rename(join(scratch, names.receipt), join(directory, names.receipt));
    return {
      moduleUrl: pathToFileURL(join(directory, 'server.js')).href,
      manifestSha256: receiptSha256,
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Supply a lazy native builder only for unbundled server modules in the checkout layout. */
export function windowsDevOwnerResolver(
  moduleUrl: string,
  architecture: WindowsOwnerArchitecture,
  dorkHome: string
) {
  const entry = new URL(moduleUrl);
  if (
    entry.protocol !== 'file:' ||
    entry.hostname ||
    /\.asar(?:\.unpacked)?\//i.test(entry.pathname) ||
    !sourceEntry.test(entry.pathname)
  )
    return undefined;
  const builder = new URL('../../../../../scripts/windows-opencode-owner.mjs', entry);
  return async () => {
    const home = await realpath(dorkHome);
    const root = await physicalDirectory(join(home, 'runtime-child-bundles'));
    const directory = await physicalDirectory(join(root, `opencode-owner-win32-${architecture}`));
    let built = builds.get(directory);
    if (!built) {
      const attempt = buildToCache(builder, directory, architecture);
      builds.set(directory, attempt);
      void attempt.catch(() => {
        if (builds.get(directory) === attempt) builds.delete(directory);
      });
      built = attempt;
    }
    return resolveWindowsSidecarOwner({ architecture, ...(await built) });
  };
}
