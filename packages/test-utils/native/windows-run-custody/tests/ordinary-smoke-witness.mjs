/** Drive the stock Windows project smoke entry against one prepared inert executable. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { checkedBytes } from '../../../src/run-custody/windows/artifact-files.mjs';
import {
  buildLocalWindowsPath,
  windowsCustodySha256,
} from '../../../src/run-custody/windows/build-inputs.mjs';

const execute = promisify(execFile);
const run = fileURLToPath(new URL('../../../../../scripts/harness-smoke/run.ts', import.meta.url));
const setupMessage = 'Prepare the Windows smoke helper and use its matching build digest.';

function fixtureEnvironment(home, temporary, git, manifestSha256) {
  const systemRoot = buildLocalWindowsPath(process.env.SystemRoot);
  return {
    PATH: [dirname(process.execPath), dirname(git), join(systemRoot, 'System32')].join(delimiter),
    SystemRoot: systemRoot,
    WINDIR: systemRoot,
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    TEMP: temporary,
    TMP: temporary,
    TMPDIR: temporary,
    DORK_HOME: join(home, '.dork'),
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    DORKOS_TEST_RUNTIME: 'true',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TEMPLATE_DIR: join(home, 'empty-git-template'),
    TSX_DISABLE_CACHE: '1',
    // The ordinary admission check receives a fixed fixture-only value. The
    // only selectable executable is the byte-verified, non-networked PE below.
    DORKOS_HARNESS_SMOKE: '1',
    OPENROUTER_API_KEY: 'not-a-real-key-inert-windows-fixture-only',
    ...(manifestSha256 ? { GUARDIAN_MANIFEST_SHA256: manifestSha256 } : {}),
  };
}

async function observe(root, bytes, git, manifestSha256) {
  const home = join(root, 'home');
  const reports = join(root, 'reports');
  const temporary = join(root, 'temp');
  const binary = join(root, 'opencode.exe');
  for (const directory of [join(home, 'empty-git-template'), reports, temporary]) {
    await mkdir(directory, { recursive: true });
  }
  await writeFile(binary, bytes, { flag: 'wx' });
  const args = [
    '--import',
    import.meta.resolve('tsx'),
    run,
    'opencode',
    '--scenario',
    'project',
    '--binary',
    binary,
    '--model',
    'offline/windows-smoke-fixture',
    '--report',
    reports,
  ];
  // The normal runner owns its target. This outer bound includes its full
  // 300-second operation and bounded owned cleanup.
  const result = await execute(process.execPath, args, {
    cwd: home,
    env: fixtureEnvironment(home, temporary, git, manifestSha256),
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    maxBuffer: 256 * 1024,
    timeout: 330_000,
  }).catch((error) => ({
    code: error.code,
    signal: error.signal,
    stdout: error.stdout ?? '',
  }));
  // The PE deliberately does not exercise a skill. Both ordinary CLI runs
  // produce a failed report with a different, independently checked reason.
  assert.ok(result.code === 1 && result.signal === null, 'Expected a completed smoke report');
  const reportsFound = await readdir(reports);
  assert.equal(reportsFound.length, 1, 'Expected one project report');
  assert.match(reportsFound[0], /-opencode\.md$/);
  const markdown = (await checkedBytes(join(reports, reportsFound[0]), 64 * 1024)).toString();
  assert.deepEqual(await readdir(temporary), [], 'Smoke fixture cleanup was incomplete');
  return { stdout: result.stdout, markdown, marker: join(root, 'fixture-started') };
}

async function witness(directory, fixtureSha256, manifestSha256) {
  const name = process.arch + '-ordinary-smoke-fixture.exe';
  const bytes = await checkedBytes(join(await realpath(directory), name), 8 * 1024 * 1024);
  assert.equal(windowsCustodySha256(bytes), fixtureSha256, 'Unexpected inert executable bytes');
  const git = await realpath(
    join(buildLocalWindowsPath(process.env.ProgramFiles), 'Git', 'cmd', 'git.exe')
  );
  const scratch = await mkdtemp(
    join(buildLocalWindowsPath(process.env.RUNNER_TEMP), 'ordinary-smoke-')
  );

  const missing = await observe(join(scratch, 'missing'), bytes, git);
  assert.ok(missing.markdown.includes('**FAIL** ' + '`opencode-probe`'));
  assert.ok(missing.markdown.includes(setupMessage));
  await assert.rejects(checkedBytes(missing.marker, 64), { code: 'ENOENT' });

  const positive = await observe(join(scratch, 'prepared'), bytes, git, manifestSha256);
  assert.equal((await checkedBytes(positive.marker, 64)).toString(), 'ordinary-smoke-fixture\n');
  assert.ok(positive.markdown.includes('**PASS** ' + '`sentinel`'));
  assert.ok(!positive.markdown.includes('**FAIL** ' + '`opencode-probe`'));
  assert.match(
    positive.stdout,
    /Note: The turn exited with code 23\.\r?\nstderr:\r?\nordinary Windows smoke fixture diagnostic/
  );

  await rm(scratch, { recursive: true });
  return {
    architecture: process.arch,
    node: process.version,
    fixtureSha256,
    manifestSha256,
    project: { targetExit: 23, stdoutObserved: true, stderrObserved: true, cleanup: 'removed' },
    missingPreparation: { targetStarted: false, cleanup: 'removed' },
  };
}

if (import.meta.main) {
  const [directory, fixtureSha256, manifestSha256, ...rest] = process.argv.slice(2);
  const validDigest = (value) => /^[a-f0-9]{64}$/.test(value ?? '');
  if (
    process.platform !== 'win32' ||
    !['x64', 'arm64'].includes(process.arch) ||
    process.versions.node !== '24.19.0' ||
    !directory ||
    !validDigest(fixtureSha256) ||
    !validDigest(manifestSha256) ||
    rest.length
  ) {
    throw new Error('Select the exact fixture and guardian build on a native Node 24.19.0 runner');
  }
  process.stdout.write(
    JSON.stringify(await witness(directory, fixtureSha256, manifestSha256)) + '\n'
  );
}
