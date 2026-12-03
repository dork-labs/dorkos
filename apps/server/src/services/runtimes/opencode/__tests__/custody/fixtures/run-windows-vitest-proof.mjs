/** Observe disposable owner connections from the stock Windows Vitest entry points. */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync, spawn } from 'node:child_process';
import console from 'node:console';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import process from 'node:process';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { startFixtureObserver } from './windows-vitest-owner.mjs';

const gateCase = 'provides only cloneable custody metadata to the actual server project worker';
const ownerCase =
  'opens a separate disposable owner channel through the stock Windows Vitest broker';
const observedFile = 'src/services/runtimes/opencode/__tests__/custody/vitest-project.test.ts';

const pollMs = 25;
const holdWorkerMs = 12_000;

async function until(check, deadline, description) {
  while (Date.now() < deadline) {
    const value = await check();
    if (value !== undefined) return value;
    await wait(pollMs);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function receipt(root, filename) {
  let bytes;
  try {
    bytes = await readFile(join(root, filename));
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  assert.ok(bytes.length <= 64 * 1024, 'Fixture receipt exceeded its size bound');
  return JSON.parse(bytes);
}

/** Supply only the throwaway profile and the Windows tools needed by the fixture. */
export function fixtureEnvironment(root) {
  const environment = {
    PATH: [
      dirname(process.execPath),
      join(process.env.SystemRoot ?? 'C:\\Windows', 'System32'),
    ].join(delimiter),
    HOME: root,
    USERPROFILE: root,
    TEMP: root,
    TMP: root,
    TMPDIR: root,
    DORK_HOME: join(root, '.dork'),
    CLAUDE_CONFIG_DIR: join(root, '.claude'),
    DORKOS_TEST_RUNTIME: 'true',
  };
  for (const name of ['SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'SystemDrive'])
    if (process.env[name] !== undefined) environment[name] = process.env[name];
  return environment;
}

function ownedRunner(cwd, args, environment, executable = process.execPath) {
  const log = { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  const child = spawn(executable, args, {
    cwd,
    env: environment,
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const name of ['stdout', 'stderr']) {
    child[name].on('data', (chunk) => {
      const available = 32 * 1024 - log[name].length;
      if (available > 0) log[name] = Buffer.concat([log[name], chunk.subarray(0, available)]);
    });
  }
  let exit;
  let closed = false;
  let error;
  child.once('error', (value) => {
    error = value;
  });
  child.once('exit', (code, signal) => {
    exit = { code, signal };
  });
  child.once('close', () => {
    closed = true;
  });
  return {
    child,
    log,
    exit() {
      if (error) throw error;
      return exit;
    },
    closed: () => (closed ? true : undefined),
  };
}

function sameWorker(receipt, worker) {
  assert.equal(receipt.pid, worker.pid);
  assert.equal(receipt.parentPid, worker.parentPid);
}

function checkPass(report, testName) {
  assert.ok(report, 'Missing Vitest case report');
  assert.equal(report.success, true);
  assert.equal(report.numPassedTests, 1);
  const passed = report.testResults.flatMap((file) =>
    file.assertionResults.filter((test) => test.status === 'passed').map((test) => test.title)
  );
  assert.deepEqual(passed, [testName]);
}

function connectedOwners(events, mainPid) {
  const [main, scope] = events;
  assert.equal(main?.kind, 'connected');
  assert.equal(main?.role, 'main');
  assert.equal(main.pid, mainPid);
  assert.equal(scope?.kind, 'connected');
  assert.equal(scope?.role, 'scope');
  assert.equal(scope.parentPid, main.pid);
  assert.notEqual(scope.pid, main.pid);
  assert.equal(scope.endpointId, main.endpointId);
  return { main, scope };
}

/** Recognize the two exact stock root configuration failures seen on Windows ia32. */
export function isIa32RootBindingUnavailable(stderr) {
  const lines = stripVTControlCharacters(stderr)
    .split(/\r?\n/)
    .map((line) => line.trim());
  const configs = lines.filter((line) => line.startsWith('failed to load config from '));
  if (configs.length !== 2) return false;
  for (const app of ['client', 'design-system']) {
    if (!configs.some((line) => line.replaceAll('\\', '/').endsWith(`/apps/${app}/vite.config.ts`)))
      return false;
  }
  const errors = lines.filter((line) => /^(?:\[cause\]: )?\w*Error:/.test(line));
  const missing = "Error: Cannot find module '../lightningcss.win32-ia32-msvc.node'";
  return (
    errors.length === 3 &&
    errors[0].startsWith('AggregateError: Failed to initialize projects.') &&
    errors[1] === missing &&
    errors[2] === missing
  );
}

/** Decode only the bounded transcript for this already-correlated worker. */
export function workerObserverFacts(stdout, pid, architecture) {
  const lines = stdout.split(/\r?\n/);
  const partial = lines.pop();
  assert.ok(lines.length <= 2 && lines.every((line) => line.length <= 64) && partial.length <= 64);
  if (!lines.length) return {};
  assert.equal(lines[0], `held ${pid} ${architecture}`);
  const held = { pid, architecture };
  if (lines.length === 1) return { held };
  assert.equal(partial, '');
  const terminal = /^terminal ([1-9]\d{0,9}) (\d{1,10})$/.exec(lines[1]);
  assert.ok(terminal && Number(terminal[1]) === pid && Number(terminal[2]) <= 0xffffffff);
  return { held, terminal: { pid, code: Number(terminal[2]) } };
}

function readWorkerMarker(root, runner, filename, deadline) {
  return until(
    () => {
      if (runner.exit()) throw new Error('Fixture main exited before the worker hold');
      return receipt(root, filename);
    },
    deadline,
    filename
  );
}

/** End this fixture's main only while the matching worker and both observed owners are held. */
export async function stopHeldMain(observation, runner, observer, admissionDeadline) {
  const { events, workerHeld } = observation;
  const { stopAt } = workerHeld;
  const timing = { receivedAt: Date.now(), admissionDeadline };
  observation.holdTiming = timing;
  assert.ok(Number.isSafeInteger(stopAt), 'Invalid worker hold deadline');
  const startAt = stopAt - holdWorkerMs;
  // Separate Windows processes can timestamp the same instant differently.
  // Allow one ordinary poll, never extend the hold or the observer's admission.
  if (startAt > timing.receivedAt) {
    assert.ok(startAt - timing.receivedAt <= pollMs, 'Worker clock leads by more than one poll');
    assert.ok(
      timing.receivedAt + pollMs < Math.min(admissionDeadline, stopAt),
      'No time to recheck the worker hold'
    );
    await wait(pollMs);
  }
  // No await between these fresh observations and ending the owned main.
  assert.ok(!runner.exit(), 'Fixture main already exited');
  assert.equal(events.length, 2, 'Both owners must still be connected');
  const { scope } = connectedOwners(events, runner.child.pid);
  sameWorker(workerHeld, scope);
  if (observer) {
    const facts = workerObserverFacts(observer.log.stdout.toString(), scope.pid, process.arch);
    assert.ok(!observer.exit() && !facts.terminal, 'Fixture worker ended before main');
    assert.ok(facts.held, 'Missing live worker handle');
    assert.deepEqual(facts.held, observation.workerHandle);
  }
  const now = Date.now();
  timing.checkedAt = now;
  assert.ok(now >= timing.receivedAt && now >= startAt, 'Worker hold has not begun on this clock');
  assert.ok(now < stopAt && now < admissionDeadline, 'Worker hold or admission expired');
  assert.equal(runner.child.kill(), true, 'Could not end the owned fixture main');
  return scope;
}

async function observeWorkerAfterMain(root, observation, scope, stopAt, terminalObserver) {
  const milestones = [
    ['workerResumed', 'worker-resumed.json'],
    ['workerCleaned', 'worker-cleaned.json'],
    ['workerExit', 'worker-exit.json'],
  ];
  await until(
    async () => {
      for (const [key, filename] of milestones) {
        if (observation[key]) continue;
        const marker = await receipt(root, filename);
        if (!marker) continue;
        sameWorker(marker, scope);
        assert.ok(Number.isSafeInteger(marker.completedAt) && marker.completedAt >= stopAt);
        observation[key] = marker;
      }
      if (terminalObserver) {
        const { terminal } = workerObserverFacts(
          terminalObserver.log.stdout.toString(),
          scope.pid,
          process.arch
        );
        if (terminal && !observation.workerTerminal)
          observation.workerTerminal = { ...terminal, observedAt: Date.now() };
        const exit = terminalObserver.exit();
        if (exit) assert.deepEqual(exit, { code: 0, signal: null });
        if (terminalObserver.closed()) {
          assert.ok(observation.workerTerminal, 'Missing exact native worker terminal state');
          return (observation.events.length > 3 && exit !== undefined) || undefined;
        }
        return undefined;
      }
      return (
        (observation.events.length > 3 && milestones.every(([key]) => observation[key])) ||
        undefined
      );
    },
    stopAt + 8_000,
    'worker scope close and lifecycle'
  );
  if (terminalObserver) {
    assert.ok(observation.workerTerminal.observedAt < stopAt);
    assert.ok(observation.events[3].observedAt < stopAt);
    observation.workerOutcome = 'stock-worker-co-exited';
    return;
  }
  const { workerResumed, workerCleaned, workerExit } = observation;
  assert.ok(Number.isInteger(workerExit.code));
  assert.ok(workerResumed.completedAt <= workerCleaned.completedAt);
  assert.ok(workerCleaned.completedAt <= workerExit.completedAt);
  observation.workerOutcome = 'independent-worker-exit';
}

/** Own a single fixture process and join the exact observer facts for its selected case. */
export async function runOwnerCase({
  cwd,
  args,
  mode,
  entry,
  directory,
  manifestSha256,
  terminalExecutable,
}) {
  assert.ok(['declined', 'main', 'scope'].includes(mode));
  const root = await mkdtemp(join(tmpdir(), 'dorkos-vitest-owners-'));
  const deadline = Date.now() + 90_000;
  const events = [];
  const testName = mode === 'declined' ? gateCase : ownerCase;
  const observation = { mode, testName, events };
  let observer;
  let runner;
  let terminalObserver;
  let completed = false;
  try {
    observer = await startFixtureObserver((fact) => {
      const mainAlive =
        runner !== undefined && runner.child.exitCode === null && runner.child.signalCode === null;
      events.push({ ...fact, mainAlive, observedAt: Date.now() });
    });
    const reportPath = join(root, 'vitest-report.json');
    const environment = {
      ...fixtureEnvironment(root),
      DORKOS_TEST_WINDOWS_VITEST_CUSTODY_PROOF: JSON.stringify({
        directory,
        manifestSha256,
        observerPort: observer.port,
        holdWorkerMs: mode === 'main' ? holdWorkerMs : undefined,
      }),
    };
    runner = ownedRunner(
      cwd,
      [...args, `--testNamePattern=^${testName}$`, `--outputFile=${reportPath}`],
      environment
    );
    observation.mainPid = runner.child.pid;
    if (mode === 'main') {
      let holdAdmissionDeadline = deadline;
      if (terminalExecutable) {
        const current = await readWorkerMarker(root, runner, 'worker-observing.json', deadline);
        const { scope } = connectedOwners(events, runner.child.pid);
        sameWorker(current, scope);
        assert.equal(events.length, 2, 'Both owners must still be connected');
        const remaining = current.deadline - Date.now();
        assert.ok(Number.isSafeInteger(remaining) && remaining > 0 && remaining <= 15_000);
        terminalObserver = ownedRunner(
          cwd,
          [scope.endpointId, String(scope.pid), String(remaining)],
          environment,
          terminalExecutable
        );
        holdAdmissionDeadline = current.deadline;
        observation.workerHandle = await until(
          () => {
            const facts = workerObserverFacts(
              terminalObserver.log.stdout.toString(),
              scope.pid,
              process.arch
            );
            assert.ok(
              !terminalObserver.exit() && !facts.terminal,
              'Fixture worker ended before main'
            );
            return facts.held;
          },
          holdAdmissionDeadline,
          'the exact retained live worker'
        );
      }
      const workerHeld = await readWorkerMarker(
        root,
        runner,
        'worker-held.json',
        holdAdmissionDeadline
      );
      observation.workerHeld = workerHeld;
      const scope = await stopHeldMain(
        observation,
        runner,
        terminalObserver,
        holdAdmissionDeadline
      );
      const { stopAt } = workerHeld;
      const firstClose = await until(() => events[2], stopAt, 'main close while scope is held');
      assert.equal(firstClose.role, 'main');
      assert.ok(firstClose.observedAt < stopAt);
      await observeWorkerAfterMain(root, observation, scope, stopAt, terminalObserver);
    }

    const result = await until(() => runner.exit(), deadline, 'the owned Vitest exit');
    observation.result = result;
    await until(() => runner.closed(), deadline, 'the owned stdio close');
    if (
      mode === 'declined' &&
      entry === 'root' &&
      process.arch === 'ia32' &&
      process.version === 'v22.23.3' &&
      result.code === 1 &&
      result.signal === null &&
      events.length === 0 &&
      isIa32RootBindingUnavailable(runner.log.stderr.toString())
    ) {
      completed = true;
      return { ...observation, status: 'unavailable', reason: 'lightningcss-win32-ia32-binding' };
    }
    if (mode === 'main') {
      assert.ok(result.code !== 0 || result.signal !== null);
    } else {
      assert.deepEqual(result, { code: 0, signal: null });
      checkPass(await receipt(root, 'vitest-report.json'), testName);
    }
    const sequence = events.map(({ kind, role }) => `${kind}:${role}`);
    if (mode === 'declined') {
      assert.deepEqual(sequence, []);
    } else {
      const { main, scope } = connectedOwners(events, runner.child.pid);
      const [, , firstClose, secondClose] = events;
      assert.ok(events.every((fact) => fact.endpointId === main.endpointId));
      assert.deepEqual(
        sequence,
        mode === 'main'
          ? ['connected:main', 'connected:scope', 'closed:main', 'closed:scope']
          : ['connected:main', 'connected:scope', 'closed:scope', 'closed:main']
      );
      assert.equal(firstClose.pid, mode === 'main' ? main.pid : scope.pid);
      assert.equal(secondClose.pid, mode === 'main' ? scope.pid : main.pid);
      if (mode === 'scope') assert.equal(firstClose.mainAlive, true);
    }
    completed = true;
    return { ...observation, status: 'passed' };
  } catch (error) {
    if (runner && (runner.child.exitCode !== null || runner.child.signalCode !== null)) {
      observation.result = { code: runner.child.exitCode, signal: runner.child.signalCode };
    }
    return {
      ...observation,
      events: events.slice(),
      status: 'failed',
      failure: error.message,
    };
  } finally {
    const cleanupDeadline = Date.now() + 4_000;
    const processes = { Vitest: runner, 'Worker observer': terminalObserver };
    await Promise.all(
      Object.values(processes).map(async (owned) => {
        if (!owned || owned.closed()) return;
        if (owned.child.exitCode === null && owned.child.signalCode === null) owned.child.kill();
        await until(() => owned.closed(), cleanupDeadline, 'fixture stdio cleanup').catch(
          () => undefined
        );
      })
    );
    await observer?.close();
    if (completed) {
      await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } else {
      for (const [label, owned] of Object.entries(processes)) {
        if (!owned) continue;
        for (const [name, bytes] of Object.entries(owned.log)) {
          await writeFile(join(root, `${label}-${name}.log`), bytes, { flag: 'wx' });
          if (bytes.length > 0)
            console.error(`${label} ${name}: ${JSON.stringify(bytes.toString())}`);
        }
      }
      console.error(`Windows Vitest fixture evidence retained at ${root}`);
    }
  }
}

async function main() {
  const [directory, manifestSha256, terminalExecutable, terminalSha256, ...remaining] =
    process.argv.slice(2);
  if (
    process.platform !== 'win32' ||
    !directory ||
    !isAbsolute(directory) ||
    !/^[a-f0-9]{64}$/.test(manifestSha256) ||
    !terminalExecutable ||
    !isAbsolute(terminalExecutable) ||
    !/^[a-f0-9]{64}$/.test(terminalSha256) ||
    remaining.length !== 0
  )
    throw new Error('Windows Vitest proof requires the prepared inbox and worker observer digests');
  const terminalBytes = await readFile(terminalExecutable);
  if (createHash('sha256').update(terminalBytes).digest('hex') !== terminalSha256)
    throw new Error('The Windows Vitest worker observer does not match its build digest');
  const server = fileURLToPath(new URL('../../../../../../../', import.meta.url));
  const root = join(server, '..', '..');
  const require = createRequire(import.meta.url);
  const vitest = join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs');
  const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  execFileSync('git', ['diff', '--quiet', 'HEAD'], { cwd: root });
  const sharedArgs = [
    vitest,
    'run',
    '--pool=forks',
    '--maxWorkers=1',
    '--retry=0',
    '--reporter=json',
  ];
  const failures = [];
  for (const [entry, cwd, entryArgs] of [
    ['root', root, ['--project=server', 'apps/server/' + observedFile]],
    ['direct', server, ['--config=vitest.config.ts', observedFile]],
  ]) {
    for (const mode of ['declined', 'scope', 'main']) {
      let result;
      try {
        result = await runOwnerCase({
          mode,
          entry,
          cwd,
          args: [...sharedArgs, ...entryArgs],
          directory,
          manifestSha256,
          terminalExecutable,
        });
      } catch (error) {
        result = { status: 'failed', mode, failure: error.message };
      }
      console.log(
        JSON.stringify({
          version: 1,
          source,
          manifestSha256,
          terminalSha256,
          node: process.version,
          arch: process.arch,
          entry,
          ...result,
        })
      );
      if (result.status === 'unavailable') break;
      if (result.status === 'failed') {
        failures.push(entry + ':' + mode);
        console.error(`Stock Windows Vitest ${entry} ${mode} failed: ${result.failure}`);
      }
    }
  }
  if (failures.length > 0)
    throw new Error(`Stock Windows Vitest cases failed: ${failures.join(', ')}`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
