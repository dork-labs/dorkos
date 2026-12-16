/**
 * DorkOS trusts an install's record only when it matches what DorkOS anchored
 * when it installed the package (DOR-4015). Fails closed everywhere else.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { installFolderDigest } from '../../install-digest.js';
import { readProjectInstalls, recordProjectInstall } from '../../project-install-index.js';
import {
  computeInstalledFiles,
  writeInstalledFiles,
  type InstalledFiles,
} from '../installed-files.js';
import {
  anchorInstalledRecord,
  forgetInstallTrust,
  readAnchoredInstalledFiles,
} from '../record-anchors.js';

const MANIFEST = '.dork/extensions/notes/extension.json';
const OPTS = {
  identity: { name: 'pkg', type: 'plugin' as const },
  userEditable: [],
  npmRan: false,
};

let tmp: string;
let dorkHome: string;

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'record-anchors-')));
  dorkHome = path.join(tmp, 'home');
  await fs.mkdir(dorkHome);
});

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

/** A plugin folder at `root` with one mini app and its record, as the installer writes it. */
async function installAt(root: string): Promise<InstalledFiles> {
  await fs.mkdir(path.join(root, path.dirname(MANIFEST)), { recursive: true });
  await fs.writeFile(path.join(root, MANIFEST), '{"id":"notes","name":"Notes"}');
  const record = await computeInstalledFiles(root, OPTS);
  await writeInstalledFiles(root, record);
  return record;
}

/** Rewrite the record in place, as anything with write access could. */
async function rewrite(root: string, change: (record: InstalledFiles) => InstalledFiles) {
  const file = path.join(root, '.dork', 'installed-files.json');
  await fs.writeFile(file, JSON.stringify(change(JSON.parse(await fs.readFile(file, 'utf-8')))));
}

/** Add a planted mini app's manifest to a record, with a made-up hash. */
const planted = (record: InstalledFiles): InstalledFiles => ({
  ...record,
  files: { ...record.files, '.dork/extensions/planted/extension.json': `sha256:${'0'.repeat(64)}` },
});

/** Record an untouched project install in the index, as the installer does. */
async function indexProjectInstall(root: string): Promise<void> {
  const digest = await installFolderDigest(root);
  if (digest.kind !== 'digest') throw new Error(digest.kind);
  const projectPath = path.resolve(root, '..', '..', '..');
  await recordProjectInstall(dorkHome, {
    projectPath,
    installRoot: root,
    name: 'pkg',
    installDigest: digest.digest,
  });
}

describe('record anchors', () => {
  it('trusts the record it anchored, and no change to its mini apps afterwards', async () => {
    const root = path.join(dorkHome, 'plugins', 'pkg');
    await anchorInstalledRecord(dorkHome, root, await installAt(root));
    expect(await readAnchoredInstalledFiles(dorkHome, root)).not.toBeNull();

    await rewrite(root, planted);

    expect(await readAnchoredInstalledFiles(dorkHome, root)).toBeNull();
  });

  it('keeps trusting a record DorkOS rewrote for its own bookkeeping', async () => {
    const root = path.join(dorkHome, 'plugins', 'pkg');
    await anchorInstalledRecord(dorkHome, root, await installAt(root));

    await rewrite(root, (record) => ({ ...record, savedCopies: 1 }));

    expect(await readAnchoredInstalledFiles(dorkHome, root)).not.toBeNull();
  });

  it('anchors what the install staged, not what is on disk when it lands', async () => {
    const root = path.join(dorkHome, 'plugins', 'pkg');
    const staged = await installAt(root);
    await rewrite(root, planted);

    await anchorInstalledRecord(dorkHome, root, staged);

    expect(await readAnchoredInstalledFiles(dorkHome, root)).toBeNull();
  });

  it('trusts no record in a global install made before anchors', async () => {
    const root = path.join(dorkHome, 'plugins', 'pkg');
    await installAt(root);

    expect(await readAnchoredInstalledFiles(dorkHome, root)).toBeNull();
  });

  it('anchors an untouched project install made before anchors, and not an edited one', async () => {
    const untouched = path.join(tmp, 'project-a', '.dork', 'plugins', 'pkg');
    const edited = path.join(tmp, 'project-b', '.dork', 'plugins', 'pkg');
    for (const root of [untouched, edited]) {
      await installAt(root);
      await indexProjectInstall(root);
    }
    await fs.writeFile(path.join(edited, MANIFEST), '{"id":"notes","name":"Changed"}');

    expect(await readAnchoredInstalledFiles(dorkHome, untouched)).not.toBeNull();
    expect(await readAnchoredInstalledFiles(dorkHome, edited)).toBeNull();
    // Anchored now: a later change to its mini apps is refused too.
    await rewrite(untouched, planted);
    expect(await readAnchoredInstalledFiles(dorkHome, untouched)).toBeNull();
  });

  it('never anchors a project record that names a file not on disk, so planting later fails', async () => {
    const root = path.join(tmp, 'project', '.dork', 'plugins', 'pkg');
    await installAt(root);
    await indexProjectInstall(root);
    // The record leaves the folder digest; rewriting only it keeps the digest.
    await rewrite(root, planted);

    expect(await readAnchoredInstalledFiles(dorkHome, root)).toBeNull();
  });

  it('never anchors a mini app planted where the folder digest does not look', async () => {
    const root = path.join(tmp, 'project', '.dork', 'plugins', 'pkg');
    await installAt(root);
    await indexProjectInstall(root);
    // The digest skips `.git`, so this leaves it unchanged.
    const hidden = '.dork/extensions/.git/extension.json';
    await fs.mkdir(path.join(root, path.dirname(hidden)), { recursive: true });
    await fs.writeFile(path.join(root, hidden), '{"id":"hidden","name":"Hidden"}');
    const withHidden = await computeInstalledFiles(root, OPTS);
    await rewrite(root, (record) => ({
      ...record,
      files: { ...record.files, ...withHidden.files },
    }));

    expect(await readAnchoredInstalledFiles(dorkHome, root)).toBeNull();
  });

  it('trusts no record a cloned project arrives with', async () => {
    const root = path.join(tmp, 'cloned', '.dork', 'plugins', 'pkg');
    await installAt(root);

    expect(await readAnchoredInstalledFiles(dorkHome, root)).toBeNull();
  });

  it('never anchors or trusts an install folder that is itself a link', async () => {
    const real = path.join(tmp, 'elsewhere', 'pkg');
    const record = await installAt(real);
    const root = path.join(dorkHome, 'plugins', 'pkg');
    await fs.mkdir(path.dirname(root), { recursive: true });
    await fs.symlink(real, root);

    await anchorInstalledRecord(dorkHome, root, record);

    expect(await readAnchoredInstalledFiles(dorkHome, root)).toBeNull();
  });

  it('forgets the anchor and the project index entry on uninstall', async () => {
    const root = path.join(tmp, 'project', '.dork', 'plugins', 'pkg');
    const record = await installAt(root);
    await recordProjectInstall(dorkHome, {
      projectPath: path.join(tmp, 'project'),
      installRoot: root,
      name: 'pkg',
    });
    await anchorInstalledRecord(dorkHome, root, record);
    await fs.rm(root, { recursive: true });

    await forgetInstallTrust(dorkHome, root);
    await installAt(root);

    expect(await readProjectInstalls(dorkHome)).toEqual([]);
    expect(await readAnchoredInstalledFiles(dorkHome, root)).toBeNull();
  });

  it('trusts nothing once the install folder moves', async () => {
    const root = path.join(dorkHome, 'plugins', 'pkg');
    await anchorInstalledRecord(dorkHome, root, await installAt(root));
    const moved = path.join(dorkHome, 'plugins', 'pkg-moved');
    await fs.rename(root, moved);

    expect(await readAnchoredInstalledFiles(dorkHome, moved)).toBeNull();
  });
});
