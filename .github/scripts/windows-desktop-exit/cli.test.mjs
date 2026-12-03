import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkTarball, packageFacts } from './cli.mjs';

const hash = (value) => createHash('sha256').update(value).digest('hex');

test('requires an independent head and tarball pin before installation', () => {
  const head = 'a'.repeat(40);
  const sha = hash('packed');
  const build = { head, tarballSha256: sha, handoffSha256: hash('owners') };
  checkTarball(build, head, sha);
  assert.throws(() => checkTarball(build, head, hash('another package')));
  assert.throws(() => checkTarball(build, 'b'.repeat(40), sha));
});

test('binds installed entry bytes and both owners to the producer', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cli-proof-')));
  try {
    const server = join(root, 'dist', 'server');
    await mkdir(join(root, 'dist', 'bin'), { recursive: true });
    await mkdir(server);
    const version = '0.0.0';
    const entry = 'dist/bin/cli.js';
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ name: 'dorkos', version, bin: { dorkos: entry } })
    );
    await writeFile(join(root, entry), 'fixture');
    const receipts = {};
    for (const architecture of ['x64', 'arm64']) {
      const stem = join(server, 'opencode-owner-win32-' + architecture);
      const receipt = JSON.stringify({ architecture, artifactSha256: hash(architecture) });
      await writeFile(stem + '.exe', architecture);
      await writeFile(stem + '.json', receipt);
      receipts[architecture] = hash(receipt);
    }
    const handoff = hash(JSON.stringify({ version: 1, receipts }) + '\n');
    const bundle = JSON.stringify(receipts);
    const main = join(server, 'index.js');
    await writeFile(main, bundle);
    const inspect = () => packageFacts(root, version, handoff);
    assert.deepEqual(await inspect(), {
      receipts,
      cliSha256: hash('fixture'),
      serverSha256: hash(bundle),
    });
    await assert.rejects(packageFacts(root, version, hash('another build')));
    await writeFile(main, JSON.stringify({ x64: receipts.x64 }));
    await assert.rejects(inspect(), /pin/);
    await writeFile(main, bundle);
    await writeFile(join(server, 'opencode-owner-win32-arm64.exe'), 'x64');
    await assert.rejects(inspect());
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
