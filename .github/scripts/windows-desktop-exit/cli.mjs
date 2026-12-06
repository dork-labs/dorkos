/** One unmodified npm tarball, installed independently on the two native Windows runners. */
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, readdir, realpath, rename } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { checkedBytes } from '../../../packages/test-utils/src/run-custody/windows/artifact-files.mjs';
import { windowsCustodySha256 as hash } from '../../../packages/test-utils/src/run-custody/windows/build-inputs.mjs';
import {
  windowsOwnerArchitectures,
  windowsOwnerFileNames,
} from '../../../scripts/windows-opencode-owner.mjs';
import { absent, fileDigest, observeLifetime, readJson, requireRunner, writeJson } from './run.mjs';

const entry = 'dist/bin/cli.js';

/** Bind both actual owner pairs and the two bundled entries to the original producer handoff. */
export async function packageFacts(root, version, handoffSha256) {
  const pkg = await readJson(join(root, 'package.json'));
  assert.equal(pkg.name, 'dorkos');
  assert.equal(pkg.version, version);
  assert.ok([entry, './' + entry].includes(pkg.bin.dorkos));
  const server = join(root, 'dist', 'server');
  const bundle = await checkedBytes(join(server, 'index.js'), 64 * 1024 * 1024);
  const receipts = {};
  for (const arch of windowsOwnerArchitectures) {
    const { image, receipt } = windowsOwnerFileNames(arch);
    const bytes = await checkedBytes(join(server, receipt), 8192);
    const record = JSON.parse(bytes);
    assert.equal(record.architecture, arch);
    assert.equal(await fileDigest(join(server, image)), record.artifactSha256);
    receipts[arch] = hash(bytes);
    assert.ok(bundle.includes('"' + receipts[arch] + '"'), 'Missing packaged owner pin');
  }
  assert.equal(hash(JSON.stringify({ version: 1, receipts }) + '\n'), handoffSha256);
  return { receipts, serverSha256: hash(bundle), cliSha256: await fileDigest(join(root, entry)) };
}

/** Reject a stale or substituted tarball before npm reads it. */
export function checkTarball(build, head, sha256) {
  assert.equal(build.head, head);
  assert.match(build.handoffSha256, /^[a-f0-9]{64}$/);
  assert.equal(build.tarballSha256, sha256);
}

async function run(phase) {
  assert.ok(['pack', 'before-install', 'observe'].includes(phase));
  const env = process.env;
  const head = await requireRunner('cli', phase === 'pack' ? 'x64' : env.EXPECTED_ARCH);
  const temp = await realpath(env.RUNNER_TEMP);
  const directory = join(temp, 'cli-handoff');
  const tarball = join(directory, 'dorkos.tgz');
  const source = await realpath('packages/cli');
  const { version } = await readJson(join(source, 'package.json'));
  if (phase === 'pack') {
    const name = 'dorkos-' + version + '.tgz';
    assert.deepEqual(await readdir(directory), [name]);
    await rename(join(directory, name), tarball);
    const handoffSha256 = env.DORKOS_WINDOWS_OWNER_ARTIFACT_SHA256;
    const files = await packageFacts(source, version, handoffSha256);
    const build = { head, handoffSha256, tarballSha256: await fileDigest(tarball), files };
    // Send the expected hashes through the job output, independently of the tarball.
    await appendFile(env.GITHUB_OUTPUT, 'build=' + JSON.stringify(build) + '\n');
    return;
  }
  const build = JSON.parse(env.CLI_BUILD);
  assert.deepEqual(await readdir(directory), ['dorkos.tgz']);
  checkTarball(build, head, await fileDigest(tarball));
  const prefix = join(temp, 'cli-install');
  if (phase === 'before-install') return absent(prefix);

  const root = join(prefix, 'node_modules', 'dorkos');
  assert.equal(await realpath(root), root);
  const verify = async () => {
    const files = await packageFacts(root, version, build.handoffSha256);
    assert.deepEqual(files, build.files);
    return files;
  };
  const files = await verify();
  const home = await mkdtemp(join(temp, 'cli-profile-'));
  const proof = await observeLifetime({
    kind: 'cli',
    image: await realpath(process.execPath),
    args: [join(root, entry), '--no-open', '--no-tasks'],
    helper: join(root, 'dist', 'server', windowsOwnerFileNames(process.arch).image),
    home,
  });
  await verify();
  await writeJson(join(temp, 'windows-cli-exit.json'), {
    package: 'npm-installed',
    head,
    architecture: process.arch,
    node: process.version,
    handoffSha256: build.handoffSha256,
    tarballSha256: build.tarballSha256,
    ...files,
    ...proof,
  });
}

if (import.meta.main) await run(process.argv[2]);
