/** Keep exact private Windows witness outputs and raw logs from the opt-in hosted proof. */
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { constants } from 'node:fs';
import {
  appendFile,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { checkedBytes } from '../../packages/test-utils/src/run-custody/windows/artifact-files.mjs';
import { readWindowsInboxInputs } from '../../packages/test-utils/src/run-custody/windows/inbox-artifact.mjs';
import { emitWindowsInboxArtifact } from '../../packages/test-utils/src/run-custody/windows/inbox-build.mjs';

const execute = promisify(execFile);
const root = resolve('packages/test-utils/native/windows-run-custody');
const testRoot = join(root, 'tests');
const guardianFiles = ['windows-run-custody.exe', 'windows-run-custody.json'];
const companionFiles = ['owner-attempt-witness.exe', 'owner-attempt-witness.json'];
const compilerLogs = ['fixture-compile.stdout.log', 'fixture-compile.stderr.log'];
const runnerLogs = [
  'receipt.json',
  'test-events.jsonl',
  'test-stderr.log',
  'architecture.log',
  ...compilerLogs,
];

function requireDigest(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) {
    throw new Error('A separately captured Windows build digest is required');
  }
  return value;
}

async function child(script, args, logDirectory, basename, env) {
  const captured = await execute(process.execPath, [script, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
    env,
  }).catch((error) => ({
    stdout: error.stdout ?? '',
    stderr: error.stderr ?? '',
    error,
  }));
  await writeFile(join(logDirectory, basename + '.stdout.log'), captured.stdout, { flag: 'wx' });
  await writeFile(join(logDirectory, basename + '.stderr.log'), captured.stderr, { flag: 'wx' });
  return captured;
}

async function scratchDirectory(location) {
  const path = await realpath(fileURLToPath(location));
  const sourceRoot = await realpath(root);
  if (
    dirname(path).toLowerCase() !== sourceRoot.toLowerCase() ||
    !basename(path).startsWith('.build-witness-')
  ) {
    throw new Error('Unexpected Windows witness evidence directory');
  }
  return path;
}

async function copyFiles(from, to, names, optional = false) {
  await mkdir(to, { recursive: true });
  for (const name of names) {
    try {
      await copyFile(join(from, name), join(to, name), constants.COPYFILE_EXCL);
    } catch (error) {
      if (!optional || error.code !== 'ENOENT') throw error;
    }
  }
}

async function prepare(evidence) {
  const build = await child(
    resolve('packages/test-utils/src/run-custody/windows/build.mjs'),
    [],
    evidence,
    'guardian-build'
  );
  if (build.error) throw build.error;
  const manifests = JSON.parse(build.stdout);
  const digests = new Map(
    manifests.map((entry) => [entry.architecture, requireDigest(entry.manifestSha256)])
  );
  if (
    manifests.length !== 3 ||
    digests.size !== 3 ||
    !['x64', 'ia32', 'arm64'].every((arch) => digests.has(arch))
  ) {
    throw new Error('Windows build did not report the three exact architecture digests');
  }

  await appendFile(
    process.env.GITHUB_OUTPUT,
    Array.from(digests, ([arch, digest]) => arch + '_manifest=' + digest).join('\n') + '\n'
  );
}

async function prepareCompanion(handoff, evidence) {
  const guardianManifest = requireDigest(process.env.GUARDIAN_MANIFEST_SHA256);
  const previous = new Set(await readdir(root));
  const companion = await child(
    join(testRoot, 'prepare-arm64-witness-companion.mjs'),
    ['--guardian-manifest-sha256', guardianManifest],
    evidence,
    'arm64-companion-build'
  );
  if (companion.error) {
    const created = (await readdir(root)).filter(
      (name) => name.startsWith('.build-witness-arm64-') && !previous.has(name)
    );
    if (created.length === 1) {
      const scratch = await scratchDirectory(pathToFileURL(join(root, created[0])));
      await copyFiles(scratch, evidence, compilerLogs, true);
    }
    throw companion.error;
  }
  const selected = JSON.parse(companion.stdout);
  const companionSha256 = requireDigest(selected.manifestSha256);
  if (selected.architecture !== 'arm64' || selected.guardianManifestSha256 !== guardianManifest) {
    throw new Error('The prepared ARM64 companion belongs to a different guardian build');
  }
  const buildLogs = await scratchDirectory(selected.buildLogDirectory);
  const handoffLocation = await realpath(fileURLToPath(selected.handoffDirectory));
  if (handoffLocation.toLowerCase() !== join(buildLogs, 'handoff').toLowerCase()) {
    throw new Error('Unexpected ARM64 companion handoff directory');
  }
  await copyFiles(buildLogs, evidence, compilerLogs);
  await copyFiles(join(root, 'dist', 'arm64'), join(handoff, 'guardian'), guardianFiles);
  await copyFiles(handoffLocation, join(handoff, 'companion'), companionFiles);
  await appendFile(process.env.GITHUB_OUTPUT, 'arm64_companion=' + companionSha256 + '\n');
}

async function witness(arch, handoff, evidence) {
  const manifest = requireDigest(process.env.GUARDIAN_MANIFEST_SHA256);
  const args = ['--manifest-sha256', manifest];
  if (arch === 'arm64') {
    const companion = requireDigest(process.env.COMPANION_MANIFEST_SHA256);
    await copyFiles(join(handoff, 'guardian'), join(root, 'dist', 'arm64'), guardianFiles);
    args.push(
      '--companion-directory',
      join(handoff, 'companion'),
      '--companion-manifest-sha256',
      companion
    );
  }

  const execution = await child(
    join(testRoot, 'run-windows-witnesses.mjs'),
    args,
    evidence,
    'witness'
  );
  if (execution.stdout.trim()) {
    const receipt = JSON.parse(execution.stdout);
    await copyFiles(await scratchDirectory(receipt.logDirectory), evidence, runnerLogs, true);
    if (!execution.error && (receipt.status !== 'passed' || receipt.tests?.passed !== 11)) {
      throw new Error('Windows witness did not record eleven passing native cases');
    }
  } else if (!execution.error) {
    throw new Error('Windows witness produced no receipt');
  }
  if (execution.error) throw execution.error;

  const smoke = await child(
    '--test',
    ['--test-reporter=tap', join(testRoot, 'standalone-harness-witness.mjs')],
    evidence,
    'smoke'
  );
  if (smoke.error) throw smoke.error;
  if (!/^# pass 1\r?$/m.test(smoke.stdout) || !/^# skipped 0\r?$/m.test(smoke.stdout)) {
    throw new Error('The Windows smoke witness did not record its passing native test');
  }
}

/** Build with the selected Node distribution's own tool and a fresh per-run SDK directory. */
async function inboxWitness(temporary, evidence, stockVitest = false) {
  const { arch, versions } = process;
  const inbox = join(root, 'inbox');
  const sources = await readWindowsInboxInputs(inbox);
  const gyp = join(dirname(process.execPath), 'node_modules', 'npm', 'node_modules', 'node-gyp');
  const cache = await mkdtemp(join(temporary, 'custody-inbox-node-sdk-'));
  const build = await child(
    join(gyp, 'bin', 'node-gyp.js'),
    [
      'rebuild',
      '--directory=' + inbox,
      '--target=' + versions.node,
      '--arch=' + arch,
      '--devdir=' + cache,
      '--dist-url=https://nodejs.org/dist',
    ],
    evidence,
    'build',
    stockVitest
      ? {
          ...process.env,
          GYP_DEFINES: [process.env.GYP_DEFINES, 'stock_vitest_observer=true']
            .filter(Boolean)
            .join(' '),
        }
      : undefined
  );
  if (build.error) throw build.error;

  // node-gyp checks its newly downloaded headers and node.lib against Node's release sums.
  const sdk = join(cache, versions.node);
  const includes = join(sdk, 'include', 'node');
  const header = await readFile(join(includes, 'node_version.h'), 'utf8');
  const version = ['MAJOR', 'MINOR', 'PATCH']
    .map(
      (part) =>
        header.match(new RegExp('^#define NODE_' + part + '_VERSION\\s+(\\d+)\\s*$', 'm'))?.[1]
    )
    .join('.');
  if (version !== versions.node) throw new Error('The built inbox headers do not match this Node');

  const digest = async (file) =>
    createHash('sha256')
      .update(await readFile(file))
      .digest('hex');
  const file = 'custody_inbox.node';
  const compiled = join(inbox, 'build', 'Release', file);
  const prepared = await emitWindowsInboxArtifact({
    artifact: await readFile(compiled),
    architecture: arch,
    node: versions.node,
    sources,
    sourceRoot: inbox,
    parent: evidence,
  });
  const retained = join(evidence, file);
  await copyFile(compiled, retained, constants.COPYFILE_EXCL);
  const { artifactSha256, manifestSha256 } = prepared;
  const inputs = {
    node: versions.node,
    architecture: arch,
    nodeGyp: JSON.parse(await readFile(join(gyp, 'package.json'), 'utf8')).version,
    headersVersion: version,
    nodeApiHeaderSha256: await digest(join(includes, 'node_api.h')),
    nodeLibSha256: await digest(join(sdk, arch, 'node.lib')),
    artifactSha256,
    manifestSha256,
  };
  await writeFile(join(evidence, 'build.json'), JSON.stringify(inputs, null, 2) + '\n', {
    flag: 'wx',
  });

  const result = await child(
    join(inbox, 'inbox-witness.mjs'),
    ['--prepared', prepared.directory, manifestSha256],
    evidence,
    'witness'
  );
  if (result.error) throw result.error;
  const observed = JSON.parse(result.stdout);
  if (
    observed.platform !== 'win32' ||
    observed.arch !== arch ||
    observed.directory !== 'removed' ||
    observed.workerIdentityMatched !== true ||
    observed.inheritedRecordAcl !== true ||
    observed.metadataRecordsVerified !== true ||
    observed.preparedManifestSha256 !== manifestSha256 ||
    (await digest(compiled)) !== artifactSha256 ||
    (await digest(retained)) !== artifactSha256
  )
    throw new Error('Windows inbox fixture did not confirm this build and its cleanup');
  await writeFile(join(evidence, 'receipt.json'), JSON.stringify(observed, null, 2) + '\n', {
    flag: 'wx',
  });
  if (!stockVitest) return prepared;
  const observerName = 'stock-vitest-worker-observer.exe';
  const compiledObserver = join(inbox, 'build', 'Release', observerName);
  const terminalExecutable = join(evidence, observerName);
  await copyFile(compiledObserver, terminalExecutable, constants.COPYFILE_EXCL);
  const terminalSha256 = await digest(terminalExecutable);
  const observerSources = [
    'inbox/binding.gyp',
    'tests/stock-vitest-worker-observer.c',
    'owner-pipe.c',
    'owner-pipe.h',
    'guardian-io.c',
    'guardian-io.h',
  ];
  const sourceSha256 = Object.fromEntries(
    await Promise.all(
      observerSources.map(async (source) => [source, await digest(join(root, source))])
    )
  );
  if ((await digest(compiledObserver)) !== terminalSha256)
    throw new Error('The copied Windows Vitest observer does not match its build');
  await writeFile(
    join(evidence, 'stock-vitest-observer-build.json'),
    JSON.stringify(
      { architecture: arch, node: versions.node, sourceSha256, terminalSha256 },
      null,
      2
    ) + '\n',
    { flag: 'wx' }
  );
  return { ...prepared, terminalExecutable, terminalSha256 };
}

async function stockVitestWitness(temporary, evidence, sourceCommit) {
  const { directory, manifestSha256, terminalExecutable, terminalSha256 } = await inboxWitness(
    temporary,
    evidence,
    true
  );
  const result = await child(
    resolve(
      'apps/server/src/services/runtimes/opencode/__tests__/custody/fixtures/run-windows-vitest-proof.mjs'
    ),
    [directory, manifestSha256, terminalExecutable, terminalSha256],
    evidence,
    'stock-vitest'
  );
  if (result.error) {
    process.stderr.write(result.stderr);
    throw result.error;
  }

  const expected = new Set(
    ['root', 'direct'].flatMap((entry) =>
      ['declined', 'main', 'scope'].map((mode) => entry + ':' + mode)
    )
  );
  for (const line of result.stdout.trim().split(/\r?\n/)) {
    const receipt = JSON.parse(line);
    if (
      receipt.version !== 1 ||
      receipt.source !== sourceCommit ||
      receipt.manifestSha256 !== manifestSha256 ||
      receipt.terminalSha256 !== terminalSha256 ||
      receipt.arch !== process.arch ||
      receipt.node !== process.version
    )
      throw new Error('Unexpected stock Windows Vitest receipt identity');

    if (receipt.status === 'unavailable') {
      const rootCases = ['root:declined', 'root:scope', 'root:main'];
      if (
        process.arch !== 'ia32' ||
        process.version !== 'v22.23.3' ||
        receipt.entry !== 'root' ||
        receipt.mode !== 'declined' ||
        receipt.reason !== 'lightningcss-win32-ia32-binding' ||
        receipt.result?.code !== 1 ||
        receipt.result?.signal !== null ||
        !Array.isArray(receipt.events) ||
        receipt.events.length !== 0 ||
        !rootCases.every((key) => expected.has(key))
      )
        throw new Error('Unexpected stock Windows Vitest unavailable receipt');
      for (const key of rootCases) expected.delete(key);
    } else {
      if (receipt.status !== 'passed' || !expected.delete(receipt.entry + ':' + receipt.mode))
        throw new Error('Unexpected stock Windows Vitest case receipt');
      if (
        receipt.mode === 'main' &&
        (receipt.workerOutcome !== 'stock-worker-co-exited' ||
          receipt.workerHandle?.architecture !== process.arch ||
          receipt.workerHandle?.pid !== receipt.workerHeld?.pid ||
          receipt.workerTerminal?.pid !== receipt.workerHeld?.pid ||
          !Number.isInteger(receipt.workerTerminal?.code) ||
          !(receipt.workerTerminal.observedAt < receipt.workerHeld.stopAt))
      )
        throw new Error('Missing independent stock Vitest worker terminal receipt');
    }
  }
  if (expected.size > 0) throw new Error('Stock Windows Vitest did not record all eligible cases');
}

async function managedInstallWitness(temporary, evidence, source) {
  const fixtures = resolve('apps/server/src/services/runtimes/opencode/__tests__/custody/fixtures');
  const { fixtureEnvironment } = await import(
    pathToFileURL(join(fixtures, 'run-windows-vitest-proof.mjs'))
  );
  const { parse } = createRequire(resolve('packages/ci-steward/package.json'))('yaml');
  const lock = parse(await readFile('pnpm-lock.yaml', 'utf8'));
  const pins = Object.fromEntries(
    Object.entries(lock.packages)
      .filter(([name]) => name.startsWith('opencode-windows-'))
      .map(([name, pkg]) => [name, pkg.resolution.integrity])
  );
  const home = await mkdtemp(join(temporary, 'opencode-install-'));
  const identity = { source, arch: process.arch, node: process.version };
  let receipt = { status: 'failed', stage: 'runner', ...identity };
  try {
    const env = fixtureEnvironment(home);
    env.APPDATA = join(home, 'roaming');
    env.LOCALAPPDATA = join(home, 'local');
    env.DO_NOT_TRACK = '1';
    env.SystemRoot ??= 'C:\\Windows';
    env.PATH += delimiter + join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0');
    const script = join(fixtures, 'windows-managed-install.ts');
    // The job bounds the install. Ending just the probe could leave npm writing to home.
    const args = ['--import', import.meta.resolve('tsx'), script, source, JSON.stringify(pins)];
    const options = { cwd: home, env, windowsHide: true, stdio: 'ignore' };
    const runner = spawn(process.execPath, args, options);
    const [code, signal] = await once(runner, 'close');
    receipt.stage = 'receipt';
    const { managedReceipt } = await import(
      pathToFileURL(join(fixtures, 'windows-managed-receipt.mjs'))
    );
    const manifest = createRequire(import.meta.url)('../../packages/test-utils/package.json');
    const versions = manifest.optionalDependencies;
    const data = JSON.parse(await checkedBytes(join(home, 'result.json'), 4096));
    const result = managedReceipt(data, { identity, versions, pins, code, signal });
    if (result.status === 'passed') {
      receipt.stage = 'cleanup';
      await rm(home, { recursive: true, maxRetries: 3 });
    }
    receipt = result;
  } catch {
    // Preserve the failed phase without publishing machine paths or raw installer output.
  }
  const cleanup = receipt.status === 'passed' ? 'removed' : 'unconfirmed';
  const record = JSON.stringify({ ...receipt, cleanup }, null, 2) + '\n';
  await writeFile(join(evidence, 'managed-install.json'), record, { flag: 'wx' });
  if (receipt.status !== 'passed')
    throw new Error('Managed OpenCode installation and version check were not confirmed');
}

async function main() {
  const [phase, scope, ...remaining] = process.argv.slice(2);
  const phases = {
    prepare: ['x64', '24.19.0'],
    companion: ['x64', '24.19.0'],
    x64: ['x64', '24.19.0'],
    ia32: ['ia32', '22.23.3'],
    arm64: ['arm64', '24.19.0'],
  };
  if (
    remaining.length ||
    !Object.hasOwn(phases, phase) ||
    (scope !== undefined &&
      (!['inbox', 'vitest'].includes(scope) || !['x64', 'ia32', 'arm64'].includes(phase)))
  ) {
    throw new Error('Choose one Windows custody proof phase');
  }
  const [expectedArch, expectedVersion] = phases[phase];
  if (
    process.platform !== 'win32' ||
    process.arch !== expectedArch ||
    process.versions.node !== expectedVersion
  ) {
    throw new Error(
      `Windows custody proof requires Node ${expectedVersion} ${expectedArch} on Windows`
    );
  }
  const { stdout } = await execute('git', ['rev-parse', 'HEAD'], { windowsHide: true });
  const sourceCommit = stdout.trim();
  if (!/^[a-f0-9]{40}$/.test(sourceCommit) || sourceCommit !== process.env.EXPECTED_HEAD) {
    throw new Error('Windows witness checkout does not match the reviewed pull request head');
  }
  const temporary = await realpath(process.env.RUNNER_TEMP);
  const handoff = join(temporary, 'windows-custody-handoff');
  const evidence = join(temporary, 'windows-custody-evidence', phase, scope ?? '');
  await mkdir(evidence, { recursive: true });
  await writeFile(
    join(evidence, 'provenance.json'),
    JSON.stringify(
      {
        phase,
        sourceCommit,
        node: process.version,
        architecture: process.arch,
        runnerArchitecture: process.env.RUNNER_ARCH,
        image: process.env.ImageOS,
        imageVersion: process.env.ImageVersion,
        runId: process.env.GITHUB_RUN_ID,
        attempt: process.env.GITHUB_RUN_ATTEMPT,
      },
      null,
      2
    ) + '\n',
    { flag: 'wx' }
  );

  if (scope === 'vitest') {
    await stockVitestWitness(temporary, evidence, sourceCommit);
    if (phase !== 'ia32') await managedInstallWitness(temporary, evidence, sourceCommit);
  } else if (scope === 'inbox') await inboxWitness(temporary, evidence);
  else if (phase === 'prepare') await prepare(evidence);
  else if (phase === 'companion') await prepareCompanion(handoff, evidence);
  else await witness(phase, handoff, evidence);
}

try {
  await main();
} catch (error) {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
}
