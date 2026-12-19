/**
 * Which installed packages read through a symbolic link (DOR-5733). A link can
 * lead out of the folder a package sits in, so a scan that must not follow one
 * checks the package folder and every file it reads for identity.
 *
 * @module services/marketplace/installed-linked-files
 */
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { CLAUDE_PLUGIN_MANIFEST_PATH, PACKAGE_MANIFEST_PATH } from '@dorkos/marketplace/constants';
import { INSTALL_METADATA_PATH } from './installed-metadata.js';

/** What the scan reads of one package, with the folders those files sit in. */
const IDENTITY_PATHS = [
  '.dork',
  PACKAGE_MANIFEST_PATH,
  INSTALL_METADATA_PATH,
  '.claude-plugin',
  CLAUDE_PLUGIN_MANIFEST_PATH,
];

/** Whether `target` is itself a symbolic link (false when it cannot be read). */
export async function isSymlink(target: string): Promise<boolean> {
  try {
    return (await lstat(target)).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Whether reading a package's identity would go through a link: the package
 * folder, its `.dork/` or `.claude-plugin/` folder, or the manifest, sidecar or
 * plugin file in them is a symlink.
 *
 * @param packagePath - Absolute path to the package folder.
 */
export async function readsThroughLink(packagePath: string): Promise<boolean> {
  for (const path of [packagePath, ...IDENTITY_PATHS.map((rel) => join(packagePath, rel))]) {
    if (await isSymlink(path)) return true;
  }
  return false;
}
