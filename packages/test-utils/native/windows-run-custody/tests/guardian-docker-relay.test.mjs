/** Actual same-guardian synthetic pipe proof; no installed Docker or registry. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { fileURLToPath, URL } from 'node:url';
import test from 'node:test';
import { launchPrivateWindowsGuardian } from '../../../src/run-custody/windows/guardian.mjs';
import { openWindowsOwnerChannel } from '../../../src/run-custody/windows/owner-channel.mjs';
import {
  compileWindowsCustodyConsole,
  discoverWindowsCustodyToolchain,
} from '../../../src/run-custody/windows/build.mjs';
import {
  WINDOWS_CUSTODY_INPUTS,
  WINDOWS_CUSTODY_SOURCES,
  WINDOWS_CUSTODY_SDK,
  WINDOWS_CUSTODY_TARGETS,
  prepareWindowsCustodyManifest,
  readWindowsCustodySources,
  windowsCustodySha256,
} from '../../../src/run-custody/windows/build-inputs.mjs';
import { randomBytes } from 'node:crypto';

async function within(work, signal) {
  signal.throwIfAborted();
  const observing = new globalThis.AbortController();
  try {
    return await Promise.race([
      work,
      once(signal, 'abort', { signal: observing.signal }).then(() => {
        throw new Error('Owned guardian relay fixture deadline');
      }),
    ]);
  } finally {
    observing.abort();
  }
}

async function exchange(helper, executable, cwd, env, mode, signal) {
  signal.throwIfAborted();
  const binding = {
    scopeId: randomBytes(16).toString('hex'),
    attemptId: randomBytes(16).toString('hex'),
    mainCapability: randomBytes(32),
    scopeCapability: randomBytes(32),
  };
  const request = {
    executable,
    cwd,
    env,
    argv: [
      '--host=npipe:////./pipe/dorkos-eval-' + binding.scopeId,
      'image',
      'pull',
      '--quiet',
      '--',
      'fixture-local:' + mode,
    ],
    stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
  };
  const native = launchPrivateWindowsGuardian({
    helper,
    request,
    binding,
    startupMs: 10000,
    bridge: { mode: 'docker-pull-v1', relayFd: 6 },
  });
  const owners = [];
  let joined = false;
  let failed = false,
    primary,
    receipt;
  const cleanupErrors = [];
  let server, lines;
  const observed = { mode, joined: false };
  try {
    const terminal = native.terminal;
    terminal.then(
      (result) => {
        observed.terminal = result;
      },
      () => {}
    );
    const relayClosed = once(native.relay, 'close');
    relayClosed.catch(() => {});
    const outputEnded = once(native.stdout, 'end');
    outputEnded.catch(() => {});
    const errorEnded = once(native.stderr, 'end');
    errorEnded.catch(() => {});
    lines = createInterface({ input: native.stdout });
    let receivedLine = false;
    const received = new Promise((resolve, reject) => {
      lines.once('line', (line) => {
        receivedLine = true;
        resolve([line]);
      });
      lines.once('close', () => {
        if (!receivedLine) reject(new Error('Synthetic tool closed without its response receipt'));
      });
      lines.once('error', reject);
    });
    received.catch(() => {});
    let stderrBytes = 0;
    native.stderr.on('data', (chunk) => {
      stderrBytes += chunk.length;
    });
    const complete = Promise.withResolvers();
    complete.promise.catch(() => {});
    let requests = 0;
    server = createServer((input, output) => {
      try {
        assert.equal(++requests, 1);
        assert.equal(input.method, 'POST');
        assert.equal(input.url, '/v1.52/images/create?fromImage=fixture-local&tag=stable');
        assert.equal(input.headers.host, 'api.moby.localhost');
        assert.equal(input.headers['content-length'], '0');
        assert.equal(input.headers.authorization, undefined);
        assert.equal(input.headers['x-registry-auth'], undefined);
        output.sendDate = false;
        output.setHeader('Content-Type', 'application/json');
        output.setHeader('Content-Length', '29');
        output.once('finish', () => complete.resolve());
        output.end('{"status":"fixture-complete"}');
      } catch (error) {
        complete.reject(error);
        output.destroy();
      }
    });
    server.on('error', (error) => complete.reject(error));
    server.on('clientError', (error, socket) => {
      complete.reject(error);
      socket.destroy();
    });
    native.relay.on('error', (error) => complete.reject(error));
    assert.ok(native.relay.readable && native.relay.writable);
    server.emit('connection', native.relay);
    assert.equal(await within(native.ready, signal), true);
    for (const role of ['main', 'scope'])
      owners.push(
        openWindowsOwnerChannel({
          ...binding,
          role,
          capability: binding[role + 'Capability'],
          signal,
        })
      );
    for (const owner of owners) {
      assert.equal(await within(owner.admitted, signal), true);
      assert.equal(await within(owner.confirmed, signal), true);
    }
    const identity = await within(native.spawned, signal);
    observed.pid = identity?.pid;
    assert.equal(identity?.executable, executable);
    assert.ok(identity.pid > 0 && identity.pid !== process.pid);
    assert.deepEqual(await within(received, signal), [
      mode === 'hold' ? 'bridge-response-held' : 'bridge-response-complete',
    ]);
    await within(complete.promise, signal);
    observed.completeResponse = true;
    if (mode === 'hold') process.kill(identity.pid, 0);
    const started = globalThis.performance.now();
    if (mode === 'hold') owners[1].close();
    const result = await within(terminal, signal);
    assert.equal(result.outcome, mode === 'hold' ? 'scope-owner-lost' : 'completed');
    assert.equal(result.acquired, true);
    assert.equal(result.resumed, true);
    assert.equal(result.joined, true);
    assert.equal(result.cleanupError, 0);
    assert.equal(result.code, mode === 'hold' ? 1223 : 0);
    await within(Promise.all([relayClosed, outputEnded, errorEnded]), signal);
    assert.equal(stderrBytes, 0);
    assert.equal(requests, 1);
    const elapsed = globalThis.performance.now() - started;
    assert.ok(elapsed < 10000, 'Owned guardian and streams did not join within cleanup budget');
    assert.throws(() => process.kill(identity.pid, 0), { code: 'ESRCH' });
    joined = true;
    observed.joined = true;
    receipt = {
      mode,
      pid: identity.pid,
      exactRequests: requests,
      completeResponse: true,
      joined: result.joined,
      relayClosed: true,
      outputEnded: true,
      outcome: result.outcome,
      cleanupMs: Math.ceil(elapsed),
    };
  } catch (error) {
    failed = true;
    primary = error;
  } finally {
    try {
      for (const owner of owners) {
        try {
          owner.close();
          owner.closed.catch(() => {});
        } catch {
          cleanupErrors.push('owner-close');
        }
      }
      if (!joined) {
        try {
          await native.stop(5000);
        } catch {
          cleanupErrors.push('native-stop-unconfirmed');
        }
      }
      try {
        await within(
          Promise.allSettled(owners.map((owner) => owner.closed)),
          globalThis.AbortSignal.timeout(5000)
        );
      } catch {
        cleanupErrors.push('owner-channel-join');
      }
      for (const stream of [native.relay, native.stdout, native.stderr]) {
        try {
          stream?.destroy();
        } catch {
          cleanupErrors.push('stream-close');
        }
      }
      try {
        lines?.close();
      } catch {
        cleanupErrors.push('line-reader-close');
      }
      if (server) {
        try {
          await within(
            new Promise((resolve) => server.close(() => resolve())),
            globalThis.AbortSignal.timeout(5000)
          );
        } catch {
          cleanupErrors.push('http-close');
        }
      }
      observed.cleanupErrors = cleanupErrors;
      try {
        await writeFile(
          join(cwd, 'case-' + mode + '.json'),
          JSON.stringify(observed, null, 2) + '\n',
          { flag: 'wx' }
        );
      } catch {
        cleanupErrors.push('diagnostic-persistence');
      }
    } finally {
      binding.mainCapability.fill(0);
      binding.scopeCapability.fill(0);
    }
  }
  if (failed) throw primary;
  if (cleanupErrors.length) throw new Error('Owned guardian relay fixture cleanup unconfirmed');
  return receipt;
}

test(
  'same guardian relays one synthetic Docker exchange and joins an active tool on scope loss',
  { skip: process.platform !== 'win32' || process.arch !== 'x64', timeout: 120000 },
  async (t) => {
    const signal = globalThis.AbortSignal.any([t.signal, globalThis.AbortSignal.timeout(90000)]);
    const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
    const scratch = await mkdtemp(join(await realpath(tmpdir()), 'guardian-docker-'));
    let success = false;
    try {
      const sources = await readWindowsCustodySources(root);
      for (const name of WINDOWS_CUSTODY_INPUTS)
        await writeFile(join(scratch, name), sources[name], { flag: 'wx' });
      await mkdir(join(scratch, 'tests'));
      const toolSource = await readFile(join(root, 'tests/guardian-docker-client.c'));
      await writeFile(join(scratch, 'tests/guardian-docker-client.c'), toolSource, { flag: 'wx' });
      const owner = await discoverWindowsCustodyToolchain();
      const target = WINDOWS_CUSTODY_TARGETS.find((candidate) => candidate.architecture === 'x64');
      const guardianBuild = await compileWindowsCustodyConsole(
        owner,
        target,
        scratch,
        WINDOWS_CUSTODY_SOURCES,
        'guardian-docker.exe'
      );
      const helper = join(scratch, 'guardian-docker.exe');
      const artifact = await readFile(helper);
      const manifest = prepareWindowsCustodyManifest({
        architecture: 'x64',
        compiler: guardianBuild.compiler,
        sdk: WINDOWS_CUSTODY_SDK,
        artifact,
        sources,
      });
      const toolBuild = await compileWindowsCustodyConsole(
        owner,
        target,
        scratch,
        ['guardian-io.c', 'tests/guardian-docker-client.c'],
        'synthetic-docker.exe'
      );
      const executable = join(scratch, 'synthetic-docker.exe');
      const toolHash = windowsCustodySha256(await readFile(executable));
      const receipts = [];
      for (const mode of ['complete', 'hold']) {
        assert.equal(windowsCustodySha256(await readFile(helper)), manifest.artifactSha256);
        assert.equal(windowsCustodySha256(await readFile(executable)), toolHash);
        receipts.push(
          await exchange(
            helper,
            executable,
            scratch,
            { SYSTEMROOT: owner.env.SYSTEMROOT },
            mode,
            signal
          )
        );
      }
      const after = await readWindowsCustodySources(root);
      for (const name of WINDOWS_CUSTODY_INPUTS) {
        assert.deepEqual(after[name], sources[name]);
        assert.deepEqual(await readFile(join(scratch, name)), sources[name]);
      }
      assert.deepEqual(await readFile(join(scratch, 'tests/guardian-docker-client.c')), toolSource);
      assert.deepEqual(await readFile(join(root, 'tests/guardian-docker-client.c')), toolSource);
      const receipt = {
        architecture: 'x64',
        guardian: manifest.artifactSha256,
        manifest: manifest.manifestSha256,
        sources: Object.fromEntries(
          Object.entries(sources).map(([name, bytes]) => [name, windowsCustodySha256(bytes)])
        ),
        tool: toolHash,
        toolSource: windowsCustodySha256(toolSource),
        compiler: toolBuild.compiler,
        receipts,
      };
      await writeFile(join(scratch, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n', {
        flag: 'wx',
      });
      t.diagnostic(JSON.stringify(receipt));
      success = true;
    } finally {
      if (success) await rm(scratch, { recursive: true });
      else t.diagnostic('Retained owned guardian relay fixture: ' + scratch);
    }
  }
);
