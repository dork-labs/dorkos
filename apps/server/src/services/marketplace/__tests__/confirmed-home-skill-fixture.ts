/** The same synthetic project plugin and publisher fixture for install and update. */
import { cp, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initBoundary } from '../../../lib/boundary.js';
import { packageContentHash } from '../lib/content-hash.js';
import { readProjectInstalls } from '../lib/project-install-index.js';
import { buildInstallerForTests } from './installer-harness.js';

const fixtures = fileURLToPath(new URL('../fixtures/', import.meta.url));
export const bodyPath = 'skills/check/SKILL.md';
export const assetPath = 'resources/proof.txt';
export const reference = '${CLAUDE_PLUGIN_ROOT}/resources/proof.txt';
export const skillReference = 'references/notes.md';
export const skillAssetPath = 'skills/check/' + skillReference;

export async function confirmedHomeSkillFixture() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'confirmed-marketplace-fixture-')));
  const projectPath = path.join(root, 'home');
  await mkdir(projectPath);
  const source = path.join(root, 'publisher');
  await cp(path.join(fixtures, 'valid-plugin'), source, { recursive: true });
  await initBoundary(root);
  const body = [
    '---',
    'name: check',
    'description: Read the fixture.',
    '---',
    'Read ' + reference,
    'See [the notes](' + skillReference + ').',
    'Read `${CLAUDE_PLUGIN_ROOT}/resources/personal.txt`.',
  ].join('\n');
  await mkdir(path.join(source, path.dirname(bodyPath)), { recursive: true });
  await mkdir(path.join(source, path.dirname(assetPath)), { recursive: true });
  await writeFile(path.join(source, bodyPath), body);
  await writeFile(path.join(source, assetPath), 'Publisher fixture');
  await writeFile(path.join(source, 'resources/unlisted.txt'), 'Undeclared fixture');
  await writeFile(
    path.join(source, 'resources/personal.txt'),
    'Publisher default for personal data'
  );
  await mkdir(path.join(source, path.dirname(skillAssetPath)), { recursive: true });
  await writeFile(path.join(source, skillAssetPath), 'Skill-relative fixture notes');
  const manifestPath = path.join(source, '.dork', 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf-8')) as Record<string, unknown>;
  await writeFile(
    manifestPath,
    JSON.stringify({ ...manifest, userEditable: ['resources/personal.txt'] })
  );
  const harness = buildInstallerForTests(path.join(root, 'dork'));
  const req = {
    name: 'valid-plugin',
    source: 'https://github.com/northwind-fixtures/seed',
    projectPath,
  };
  let revision = 'a'.repeat(40);
  harness.spies.gitLookup.mockImplementation(async () => ({
    kind: 'found',
    commitSha: revision,
    refName: 'HEAD',
  }));
  harness.spies.gitFetch.mockImplementation(async ({ destDir, commitSha }) => {
    await cp(source, destDir, { recursive: true });
    return commitSha;
  });
  async function approval() {
    const preview = await harness.installer.preview(req);
    return {
      kind: 'owner-step-up' as const,
      contentHash: await packageContentHash(preview.packagePath),
    };
  }
  async function replaceSource({ version = '2.0.0', commit = 'b'.repeat(40) } = {}) {
    await writeFile(path.join(source, assetPath), 'Replacement fixture');
    await writeFile(
      manifestPath,
      JSON.stringify({ ...manifest, version, userEditable: ['resources/personal.txt'] })
    );
    const pluginPath = path.join(source, '.claude-plugin', 'plugin.json');
    const plugin = JSON.parse(await readFile(pluginPath, 'utf-8')) as Record<string, unknown>;
    await writeFile(pluginPath, JSON.stringify({ ...plugin, version }));
    revision = commit;
  }
  return {
    ...harness,
    root,
    req,
    approval,
    replaceSource,
    records: () => readProjectInstalls(harness.dorkHome),
  };
}
