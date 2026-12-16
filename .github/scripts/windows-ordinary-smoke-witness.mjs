/** Prepare and consume exact artifacts for the opt-in Windows project smoke witness. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { checkedBytes } from '../../packages/test-utils/src/run-custody/windows/artifact-files.mjs';
import { verifyWindowsCustodyArtifact } from '../../packages/test-utils/src/run-custody/windows/artifact.mjs';
import {
  readWindowsCustodySources,
  WINDOWS_CUSTODY_ARTIFACT,
  WINDOWS_CUSTODY_MANIFEST,
  WINDOWS_CUSTODY_PROTOCOL,
  windowsCustodySha256 as hash,
} from '../../packages/test-utils/src/run-custody/windows/build-inputs.mjs';

const label = 'run:windows-smoke-entry';
const archs = ['x64', 'arm64'];
const maxBinaryBytes = 8 * 1024 * 1024;
const fixtureName = (arch) => arch + '-ordinary-smoke-fixture.exe';
const digitString = /^[1-9][0-9]*$/;
const digest = /^[a-f0-9]{64}$/;

/** Bind the selected architecture's producer hashes to this run, attempt and exact source. */
export function selectSmokeBuild(build, identity, fixtureSourceSha256, arch) {
  assert.ok(archs.includes(arch));
  assert.deepEqual(
    build.identity,
    identity,
    'The smoke handoff belongs to a different run or head'
  );
  assert.equal(build.fixtureSourceSha256, fixtureSourceSha256, 'The inert source does not match');
  assert.deepEqual(Object.keys(build.targets).sort(), [...archs].sort());
  const selected = build.targets[arch];
  for (const field of ['guardianManifestSha256', 'guardianSha256', 'fixtureSha256']) {
    assert.match(selected[field], digest);
  }
  return selected;
}

async function requireJob(arch) {
  assert.ok(archs.includes(arch));
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, arch);
  assert.equal(process.versions.node, '24.19.0');
  const env = process.env;
  assert.equal(env.GITHUB_ACTIONS, 'true');
  assert.equal(env.RUNNER_ENVIRONMENT, 'github-hosted');
  assert.equal(env.RUNNER_ARCH, arch.toUpperCase());
  assert.equal(env.GITHUB_EVENT_NAME, 'pull_request');
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  assert.match(head, /^[a-f0-9]{40}$/);
  assert.equal(head, env.EXPECTED_HEAD);
  const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, 'utf8'));
  assert.equal(event.action, 'labeled');
  assert.equal(event.label.name, label);
  assert.equal(event.pull_request.draft, true);
  assert.equal(event.pull_request.base.ref, 'main');
  assert.equal(event.pull_request.head.repo.full_name, env.GITHUB_REPOSITORY);
  assert.equal(event.pull_request.head.sha, head);
  assert.match(env.GITHUB_RUN_ID, digitString);
  assert.match(env.GITHUB_RUN_ATTEMPT, digitString);
  return { head, runId: env.GITHUB_RUN_ID, attempt: env.GITHUB_RUN_ATTEMPT };
}

function runFixture(testRoot, file, args) {
  return JSON.parse(
    execFileSync(process.execPath, [join(testRoot, file), ...args], {
      encoding: 'utf8',
      windowsHide: true,
    })
  );
}

async function checkedGuardian(directory, sources, architecture, manifestSha256) {
  const artifact = await checkedBytes(join(directory, WINDOWS_CUSTODY_ARTIFACT), maxBinaryBytes);
  const manifest = await checkedBytes(join(directory, WINDOWS_CUSTODY_MANIFEST), 8192);
  const { sha256 } = verifyWindowsCustodyArtifact({
    artifact,
    manifest,
    expected: { architecture, protocolVersion: WINDOWS_CUSTODY_PROTOCOL, manifestSha256, sources },
  });
  return { artifact, manifest, sha256 };
}

async function writeGuardian(directory, { artifact, manifest }) {
  await mkdir(directory, { recursive: true });
  assert.equal(await realpath(directory), directory, 'Unexpected owner artifact directory');
  await writeFile(join(directory, WINDOWS_CUSTODY_ARTIFACT), artifact, { flag: 'wx' });
  await writeFile(join(directory, WINDOWS_CUSTODY_MANIFEST), manifest, { flag: 'wx' });
}

async function packageHandoff(context, identity) {
  const { handoff, root, testRoot, sources, fixtureSourceSha256 } = context;
  const manifestDigests = {
    x64: process.env.X64_GUARDIAN_MANIFEST,
    arm64: process.env.ARM64_GUARDIAN_MANIFEST,
  };
  for (const value of Object.values(manifestDigests)) assert.match(value, digest);
  await mkdir(handoff);
  const fixtures = runFixture(testRoot, 'prepare-ordinary-smoke-fixture.mjs', [handoff]);
  assert.deepEqual(fixtures.map(({ architecture }) => architecture).sort(), [...archs].sort());
  const targets = {};
  for (const { architecture, sourceSha256, fixtureSha256 } of fixtures) {
    assert.equal(sourceSha256, fixtureSourceSha256);
    assert.equal(
      hash(await checkedBytes(join(handoff, fixtureName(architecture)), maxBinaryBytes)),
      fixtureSha256
    );
    const guardianManifestSha256 = manifestDigests[architecture];
    const guardian = await checkedGuardian(
      join(root, 'dist', architecture),
      sources,
      architecture,
      guardianManifestSha256
    );
    await writeGuardian(join(handoff, architecture), guardian);
    targets[architecture] = {
      guardianManifestSha256,
      guardianSha256: guardian.sha256,
      fixtureSha256,
    };
  }
  await appendFile(
    process.env.GITHUB_OUTPUT,
    'build=' + JSON.stringify({ identity, fixtureSourceSha256, targets }) + '\n'
  );
}

async function observe(context, identity, arch) {
  const { handoff, root, testRoot, temporary, sources, fixtureSourceSha256 } = context;
  const selected = selectSmokeBuild(
    JSON.parse(process.env.SMOKE_BUILD),
    identity,
    fixtureSourceSha256,
    arch
  );
  const { guardianManifestSha256, guardianSha256, fixtureSha256 } = selected;
  assert.equal(
    hash(await checkedBytes(join(handoff, fixtureName(arch)), maxBinaryBytes)),
    fixtureSha256
  );
  const guardian = await checkedGuardian(
    join(handoff, arch),
    sources,
    arch,
    guardianManifestSha256
  );
  assert.equal(guardian.sha256, guardianSha256);
  await writeGuardian(join(root, 'dist', arch), guardian);
  const receipt = runFixture(testRoot, 'ordinary-smoke-witness.mjs', [
    handoff,
    fixtureSha256,
    guardianManifestSha256,
  ]);
  assert.deepEqual(receipt, {
    architecture: arch,
    node: process.version,
    fixtureSha256,
    manifestSha256: guardianManifestSha256,
    project: { targetExit: 23, stdoutObserved: true, stderrObserved: true, cleanup: 'removed' },
    missingPreparation: { targetStarted: false, cleanup: 'removed' },
  });
  await writeFile(
    join(temporary, 'windows-ordinary-smoke-receipt.json'),
    JSON.stringify({ identity, fixtureSourceSha256, guardianSha256, ...receipt }, null, 2) + '\n',
    { flag: 'wx' }
  );
}

async function main(phase) {
  assert.ok(phase === 'package' || phase === 'observe');
  const arch = phase === 'package' ? 'x64' : process.env.EXPECTED_ARCH;
  const identity = await requireJob(arch);
  const temporary = await realpath(process.env.RUNNER_TEMP);
  const root = await realpath('packages/test-utils/native/windows-run-custody');
  const testRoot = join(root, 'tests');
  const context = {
    temporary,
    handoff: join(temporary, 'windows-ordinary-smoke-handoff'),
    root,
    testRoot,
    sources: await readWindowsCustodySources(root),
    fixtureSourceSha256: hash(
      await checkedBytes(join(testRoot, 'ordinary-smoke-fixture.c'), 16_384)
    ),
  };
  if (phase === 'package') await packageHandoff(context, identity);
  else await observe(context, identity, arch);
}

if (import.meta.main) await main(process.argv[2]);
