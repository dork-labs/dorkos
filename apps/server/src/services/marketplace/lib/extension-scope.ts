/**
 * Which installs of a plugin leave its apps out (DOR-3539).
 *
 * DorkOS runs one copy of an app (`.dork/extensions/<id>`) for every project
 * (spec `flow-multiproject` §9.2), so a plugin installed into five agents'
 * projects used to place five copies of the same app. A plugin whose manifest
 * sets `extensionScope: 'global'` carries its apps only in the install for all
 * agents; an install into one project carries everything else.
 *
 * Only the package's manifest and the install's own scope decide it, both
 * known before anything is staged. Nothing read from an installed folder does:
 * a left-out app is never recorded as installed, so the integrity check needs
 * no exception, and anything that later appears under the path reads as added.
 *
 * @module services/marketplace/lib/extension-scope
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { gt, valid } from 'semver';
import { EFFECT_BEARING_PATHS, type MarketplacePackageManifest } from '@dorkos/marketplace';
import { installRootDirForType } from './install-roots.js';

/**
 * Whether this install leaves the package's apps out: a plugin that keeps its
 * apps for all agents, installed into one project, while an install of it for
 * all agents carries them. With no such install the project copy keeps its
 * apps, as before: leaving them out would leave the person with no app at all.
 *
 * The preview, the install and the update all ask this once each; an install
 * for all agents that appears or goes between the preview and the update
 * changes what is disclosed, and the update refuses rather than guess.
 *
 * @param manifest - The package's manifest.
 * @param projectPath - The project, for a project install; undefined for all agents.
 * @param dorkHome - The DorkOS home, where the install for all agents lives.
 */
export function leavesAppsOut(
  manifest: Pick<MarketplacePackageManifest, 'type' | 'name'> & { extensionScope?: 'global' },
  projectPath: string | undefined,
  dorkHome: string
): boolean {
  return (
    projectPath !== undefined &&
    manifest.type === 'plugin' &&
    manifest.extensionScope === 'global' &&
    sharedCopyCarriesApps(dorkHome, manifest.name)
  );
}

/** Whether the install for all agents of `name` is there and carries its apps. */
function sharedCopyCarriesApps(dorkHome: string, name: string): boolean {
  return existsSync(
    path.join(
      dorkHome,
      installRootDirForType('plugin'),
      name,
      ...EFFECT_BEARING_PATHS.extensions.split('/')
    )
  );
}

/** The apps folder, lowercased, for a case-insensitive match. */
const APPS_PATH = EFFECT_BEARING_PATHS.extensions.toLowerCase();

/**
 * Whether a package-relative POSIX path is the apps folder or inside it.
 * Case-insensitive, because on macOS and Windows `.DORK/Extensions` is the
 * same folder discovery reads.
 *
 * @param rel - A path relative to the package root, with `/` separators.
 */
export function isAppsPath(rel: string): boolean {
  const lower = rel.toLowerCase();
  return lower === APPS_PATH || lower.startsWith(`${APPS_PATH}/`);
}

/**
 * The sentence a project install that leaves the apps out shows in its
 * preview: where the apps come from, and how the two versions compare. Empty
 * when the install for all agents is on the same version, since then there is
 * nothing to say. Never a warning: nothing is wrong, the apps simply live in
 * the install for all agents.
 *
 * @param name - The package's display name.
 * @param version - The version this install puts in the project.
 * @param sharedVersion - The version installed for all agents, or null.
 */
export function describeAppsLeftOut(
  name: string,
  version: string,
  sharedVersion: string | null
): string {
  if (sharedVersion === null) {
    return `This agent gets ${name} without its app; the app runs from the install for all agents.`;
  }
  if (sharedVersion === version) return '';
  const both = `${name}'s app for all agents is on v${sharedVersion}. This agent gets v${version}.`;
  const sharedIsOlder =
    valid(sharedVersion) !== null && valid(version) !== null && gt(version, sharedVersion);
  return sharedIsOlder ? `${both} Update ${name} for all agents so both are on v${version}.` : both;
}
