/**
 * Undo an approved update (DOR-4852, Security's DOR-4856 point 7), on the
 * real installer over a local fixture: the version the update replaced comes
 * back, held to the hash its card bound; a kept copy changed after the card
 * was shown is refused and changes nothing; and there is no undo of an undo.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFile, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initBoundary } from '../../../lib/boundary.js';
import { packageContentHash } from '../lib/content-hash.js';
import { readKeptVersion } from '../previous/kept-version.js';
import { RevertRefusedError } from '../previous/revert-checks.js';
import { buildInstallerForTests } from './installer-harness.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const NOTE = path.join('.dork', 'tasks', 'sample-task', 'SKILL.md');

let root = '';
let dorkHome = '';
let source = '';
let harness: ReturnType<typeof buildInstallerForTests>;

/** Write a line into the source package, so it is a new version. */
async function edit(line: string): Promise<void> {
  await appendFile(path.join(source, NOTE), `\n${line}\n`);
}

/** Install the source as it is now, approved by its hash. */
async function approvedInstall() {
  return harness.installer.install({
    name: source,
    approvedContentHash: await packageContentHash(source),
  });
}

/** Update to the source as it is now, approved by its hash. */
async function approvedUpdate() {
  return harness.installer.update({
    name: source,
    approvedContentHash: await packageContentHash(source),
  });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'revert-update-'));
  dorkHome = path.join(root, 'dork');
  source = path.join(root, 'valid-plugin');
  await initBoundary(root);
  await cp(path.join(FIXTURES, 'valid-plugin'), source, { recursive: true });
  harness = buildInstallerForTests(dorkHome);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('undo an approved update', () => {
  it('puts back the version the update replaced, then has nothing left to undo', async () => {
    const v1 = await approvedInstall();
    const v1Note = await readFile(path.join(v1.installPath, NOTE), 'utf-8');
    await edit('version two');
    await approvedUpdate();

    const target = { name: 'valid-plugin', installRoot: v1.installPath };
    const plan = await harness.installer.previewRevert(target);
    const reverted = await harness.installer.revert({
      ...target,
      approvedContentHash: plan.contentHash,
    });

    expect(await readFile(path.join(reverted.installPath, NOTE), 'utf-8')).toBe(v1Note);
    expect(await readKeptVersion(dorkHome, reverted.installPath, 'previous')).toBeNull();
    await expect(harness.installer.previewRevert(target)).rejects.toBeInstanceOf(
      RevertRefusedError
    );
  });

  it('refuses, changing nothing, when one byte of the kept copy changed after the card', async () => {
    const v1 = await approvedInstall();
    await edit('version two');
    await approvedUpdate();
    const v2Note = await readFile(path.join(v1.installPath, NOTE), 'utf-8');
    const target = { name: 'valid-plugin', installRoot: v1.installPath };
    const plan = await harness.installer.previewRevert(target);

    const kept = (await readKeptVersion(dorkHome, v1.installPath, 'previous'))!;
    await writeFile(path.join(kept.treePath, NOTE), 'swapped after the card\n');

    const err = await harness.installer
      .revert({ ...target, approvedContentHash: plan.contentHash })
      .catch((e) => e);
    expect(err).toBeInstanceOf(RevertRefusedError);
    expect(await readFile(path.join(v1.installPath, NOTE), 'utf-8')).toBe(v2Note);
  });

  it('refuses an undo its card did not bind, and leaves the install as it was', async () => {
    const v1 = await approvedInstall();
    await edit('version two');
    await approvedUpdate();
    const v2Note = await readFile(path.join(v1.installPath, NOTE), 'utf-8');

    const err = await harness.installer
      .revert({
        name: 'valid-plugin',
        installRoot: v1.installPath,
        approvedContentHash: `sha256:${'0'.repeat(64)}`,
      })
      .catch((e) => e);
    expect(err).toBeInstanceOf(RevertRefusedError);
    expect(await readFile(path.join(v1.installPath, NOTE), 'utf-8')).toBe(v2Note);
  });

  it('refuses a kept version recorded for another package, and leaves the install as it was', async () => {
    const v1 = await approvedInstall();
    await edit('version two');
    await approvedUpdate();
    const v2Note = await readFile(path.join(v1.installPath, NOTE), 'utf-8');
    const target = { name: 'valid-plugin', installRoot: v1.installPath };
    const plan = await harness.installer.previewRevert(target);
    const kept = (await readKeptVersion(dorkHome, v1.installPath, 'previous'))!;
    const factsFile = path.join(path.dirname(kept.treePath), 'version.json');
    const facts = JSON.parse(await readFile(factsFile, 'utf-8'));
    await writeFile(factsFile, JSON.stringify({ ...facts, name: 'other-plugin' }));

    const err = await harness.installer
      .revert({ ...target, approvedContentHash: plan.contentHash })
      .catch((e) => e);
    expect(err).toBeInstanceOf(RevertRefusedError);
    expect(err.reason).toBe('the kept version is another package');
    expect(await readFile(path.join(v1.installPath, NOTE), 'utf-8')).toBe(v2Note);
  });

  it('undoes without looking the package up again, so a source that is gone still works', async () => {
    const v1 = await approvedInstall();
    const v1Note = await readFile(path.join(v1.installPath, NOTE), 'utf-8');
    await edit('version two');
    await approvedUpdate();
    await rm(source, { recursive: true, force: true });

    const target = { name: 'valid-plugin', installRoot: v1.installPath };
    const plan = await harness.installer.previewRevert(target);
    await harness.installer.revert({ ...target, approvedContentHash: plan.contentHash });

    expect(await readFile(path.join(v1.installPath, NOTE), 'utf-8')).toBe(v1Note);
  });

  it('keeps nothing to undo after an unapproved install, a fresh install, or an uninstall', async () => {
    const v1 = await approvedInstall();
    await edit('version two');
    await approvedUpdate();
    expect(await readKeptVersion(dorkHome, v1.installPath, 'previous')).not.toBeNull();

    // A fresh install has no version before it.
    await harness.installer.install({
      name: source,
      force: true,
      approvedContentHash: await packageContentHash(source),
    });
    expect(await readKeptVersion(dorkHome, v1.installPath, 'previous')).toBeNull();

    // An install nobody approved forgets what was kept.
    await harness.installer.install({ name: source, force: true });
    expect(await readKeptVersion(dorkHome, v1.installPath, 'current')).toBeNull();

    // An uninstall forgets what was kept.
    await harness.installer.install({
      name: source,
      force: true,
      approvedContentHash: await packageContentHash(source),
    });
    expect(await readKeptVersion(dorkHome, v1.installPath, 'current')).not.toBeNull();
    await harness.uninstallFlow.uninstall({ name: 'valid-plugin' });
    expect(await readKeptVersion(dorkHome, v1.installPath, 'current')).toBeNull();
  });
});
