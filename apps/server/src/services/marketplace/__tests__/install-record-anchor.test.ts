/**
 * The installer anchors the record it writes (DOR-4015): a real install and a
 * real update both leave a record DorkOS trusts, and adding a mini app to it
 * afterwards leaves none.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initBoundary } from '../../../lib/boundary.js';
import { readAnchoredInstalledFiles } from '../lib/records/record-anchors.js';
import { buildInstallerForTests } from './installer-harness.js';

const FIXTURES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');

let dorkHome: string;

beforeEach(async () => {
  dorkHome = await mkdtemp(path.join(tmpdir(), 'dorkos-record-anchor-'));
  await mkdir(path.join(dorkHome, 'plugins'), { recursive: true });
  await initBoundary(FIXTURES_DIR);
});

afterEach(async () => {
  await rm(dorkHome, { recursive: true, force: true });
});

describe('the installer anchors the record it writes', () => {
  it('on install and on update, and trusts no mini app added afterwards', async () => {
    const { installer } = buildInstallerForTests(dorkHome);
    const req = { name: path.join(FIXTURES_DIR, 'valid-plugin') };
    const root = path.join(dorkHome, 'plugins', 'valid-plugin');
    const record = path.join(root, '.dork', 'installed-files.json');

    await installer.install(req);
    expect(await readAnchoredInstalledFiles(dorkHome, root)).not.toBeNull();

    await installer.update(req);
    expect(await readAnchoredInstalledFiles(dorkHome, root)).not.toBeNull();

    const files = JSON.parse(await readFile(record, 'utf-8'));
    files.files['.dork/extensions/planted/extension.json'] = `sha256:${'0'.repeat(64)}`;
    await writeFile(record, JSON.stringify(files));
    expect(await readAnchoredInstalledFiles(dorkHome, root)).toBeNull();
  });
});
