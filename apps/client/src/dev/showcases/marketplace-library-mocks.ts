/**
 * Update-confirm states for the npm libraries a new version downloads
 * (DOR-2393), for the ConfirmUpdatesDialog showcase. Each is one global
 * plugin that runs nothing on its own, so the library list is what shows.
 */
import type {
  DisclosedEffects,
  InstallIntegrity,
  InstallationUpdateCheck,
  InstalledPackage,
  PreviewNpmDependency,
} from '@dorkos/shared/marketplace-schemas';
import type { StaleInstallation } from '@/layers/features/marketplace/lib/installed-updates';

const RUNS_NOTHING: DisclosedEffects = {
  hooks: [],
  schedules: [],
  mcpServers: [],
  lspServers: [],
  monitors: [],
  executables: [],
  skillTools: [],
  skillCommands: [],
};

/** One stale global plugin whose new version downloads `next`, installed with `installed`. */
function libraryUpdate(
  name: string,
  next: PreviewNpmDependency[],
  installed: PreviewNpmDependency[]
): StaleInstallation {
  const installPath = `/Users/kai/.dork/plugins/${name}`;
  const installation: InstalledPackage = {
    name,
    version: '1.4.0',
    type: 'plugin',
    installPath,
    scope: 'global',
  };
  const check: InstallationUpdateCheck = {
    packageName: name,
    installedVersion: '1.4.0',
    latestVersion: '1.5.0',
    hasUpdate: true,
    marketplace: 'dorkos-community',
    status: 'update-available',
    installedVersionSource: 'package',
    latestVersionSource: 'package',
    installPath,
    type: 'plugin',
    scope: 'global',
    disclosed: RUNS_NOTHING,
    installedDisclosed: RUNS_NOTHING,
    extensions: [],
    contentHash: `sha256:${name}-150`,
    npmDependencies: next,
    installedNpmDependencies: installed,
  };
  return { installation, check };
}

const ZOD = { name: 'zod', range: '^4.3.6' };
const CRON = { name: 'cronstrue', range: '~2.50.0' };
const YAML = { name: 'yaml', range: '^2.8.0' };

/** Each library state, by the name its showcase button carries. */
export const LIBRARY_UPDATE_STATES = {
  'one new library': libraryUpdate('flow', [ZOD, CRON], [ZOD]),
  'a library that became optional': libraryUpdate(
    'notes-sync',
    [ZOD, { name: 'fsevents', range: '^2.3.3', optional: true }],
    [ZOD, { name: 'fsevents', range: '^2.3.3' }]
  ),
  'unchanged libraries': libraryUpdate(
    'code-reviewer',
    [{ name: 'zod', range: '^4.4.0' }, CRON, YAML, { name: 'chalk', range: '^5.4.1' }],
    [ZOD, CRON, YAML, { name: 'chalk', range: '^5.4.1' }]
  ),
  'a long scoped name with a hidden character': libraryUpdate(
    'release-bot',
    [ZOD, { name: '@acme-internal-tools/release-notes-generator-‮exe.js', range: '^3.0.0' }],
    [ZOD]
  ),
} satisfies Record<string, StaleInstallation>;

/** Every library state's install, proven clean, so its installed list is compared with. */
export const LIBRARY_UPDATE_INTEGRITY = new Map<string, InstallIntegrity>(
  Object.values(LIBRARY_UPDATE_STATES).map((item) => [
    item.installation.installPath,
    { status: 'clean', customized: [] },
  ])
);
