import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import test from 'node:test';
import { clearTimeout, setImmediate, setTimeout } from 'node:timers';
import { tmpdir } from 'node:os';
import { withWindowsEvalArtifactHome } from '../../windows-eval-artifact-home.ts';
import { access, rm, writeFile, readFile, mkdtemp } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ownEvalServer, ServerBootCleanupError } from '../../../eval-server.ts';
import { createSandbox } from '../../../sandbox.ts';
import { KILL_GRACE_MS } from '../../owned-server.ts';
import { launchOwnedWindowsServer } from '../../owned-server-windows.ts';
const request = {
  executable: 'C:\\fixture\\node.exe',
  argv: [],
  cwd: 'C:\\fixture',
  env: {},
  stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
};
function fixture({
  mismatch = false,
  ready = true,
  cleanupError = 0,
  holdStderr = false,
  holdChannels = false,
  onStop = () => {},
} = {}) {
  let finish;
  let stops = 0;
  const terminal = new Promise((resolve) => {
    finish = resolve;
  });
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const report = {
    kind: 'terminal',
    outcome: 'completed',
    acquired: true,
    resumed: true,
    joined: true,
    error: 0,
    cleanupError,
    code: 72,
  };
  function done() {
    stdout.end();
    if (!holdStderr) stderr.end('final fixture line');
    finish(report);
  }
  const channels = [];
  const native = {
    ready: ready === true ? Promise.resolve(true) : ready,
    spawned: Promise.resolve({
      pid: 42,
      executable: mismatch ? 'C:\\other.exe' : request.executable,
    }),
    terminal,
    stdout,
    stderr,
    stdin: new Writable({
      write(c, e, cb) {
        cb();
      },
      final(cb) {
        done();
        cb();
      },
    }),
    async stop() {
      stops++;
      onStop();
      done();
      return report;
    },
  };
  return {
    complete: done,
    channels,
    get stops() {
      return stops;
    },
    protocol: {
      launch() {
        return native;
      },
      open({ signal, role }) {
        let close;
        const closed = new Promise((resolve) => {
          close = resolve;
          if (!holdChannels) signal.addEventListener('abort', resolve, { once: true });
        });
        channels.push({ role, signal });
        return { admitted: Promise.resolve(true), confirmed: Promise.resolve(true), closed, close };
      },
    },
  };
}
test('private Windows adapter preserves lanes, ordinary acknowledgment and one owned join', async () => {
  const f = fixture();
  const server = await launchOwnedWindowsServer(
    request,
    'http://127.0.0.1:1',
    async () => 'C:\\approved.exe',
    undefined,
    f.protocol
  );
  assert.deepEqual(
    f.channels.map((c) => c.role),
    ['main', 'scope']
  );
  assert.ok(f.channels.every((c) => !c.signal.aborted));
  const first = server.kill();
  assert.equal(server.kill(), first);
  await first;
  assert.equal(f.stops, 1);
  assert.ok(f.channels.every((c) => c.signal.aborted));
  assert.equal((await server.exited).code, 72);
  assert.match((await server.exited).stderr, /final fixture line/);
});
test('selected helper refusal launches nothing', async () => {
  let launches = 0;
  await assert.rejects(
    launchOwnedWindowsServer(
      request,
      'http://127.0.0.1:1',
      async () => {
        throw new Error('receipt refused');
      },
      undefined,
      {
        launch() {
          launches++;
        },
      }
    ),
    /receipt refused/
  );
  assert.equal(launches, 0);
});
test('mismatched child identity joins the actual owned attempt and releases both peers', async () => {
  const f = fixture({ mismatch: true });
  await assert.rejects(
    launchOwnedWindowsServer(
      request,
      'http://127.0.0.1:1',
      async () => 'C:\\approved.exe',
      undefined,
      f.protocol
    ),
    /did not confirm/
  );
  assert.equal(f.stops, 1);
  assert.ok(f.channels.every((c) => c.signal.aborted));
});
test('cancelled acquisition still stops its owned guardian', async () => {
  const controller = new globalThis.AbortController();
  const f = fixture({ ready: new Promise(() => {}) });
  const work = launchOwnedWindowsServer(
    request,
    'http://127.0.0.1:1',
    async () => 'C:\\approved.exe',
    controller.signal,
    f.protocol
  );
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort(new Error('fixture cancelled'));
  await assert.rejects(work, /fixture cancelled/);
  assert.equal(f.stops, 1);
});
test('unconfirmed owned join is a cleanup error, never successful disposal', async () => {
  const f = fixture({ cleanupError: 5 });
  const server = await launchOwnedWindowsServer(
    request,
    'http://127.0.0.1:1',
    async () => 'C:\\approved.exe',
    undefined,
    f.protocol
  );
  await assert.rejects(server.kill(), /cleanup could not be confirmed/);
});

test('real sandbox owner retains uncertain startup cleanup even with failure retention disabled', async () => {
  const sandbox = await createSandbox({ retainOnFailure: false });
  const root = dirname(sandbox.dorkHome);
  try {
    const f = fixture({ mismatch: true, cleanupError: 5 });
    const owner = ownEvalServer(sandbox, (signal) =>
      launchOwnedWindowsServer(
        request,
        'http://127.0.0.1:1',
        async () => 'C:\\approved.exe',
        signal,
        f.protocol
      )
    );
    let failure;
    await assert.rejects(owner.ready, (error) => {
      failure = error;
      return true;
    });
    assert.equal(await owner.finish(false), true);
    await access(sandbox.dorkHome);
    assert.ok(failure instanceof ServerBootCleanupError);
    assert.equal(f.stops, 1);
    assert.ok(f.channels.every((c) => c.signal.aborted));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  const safe = await createSandbox({ retainOnFailure: false });
  const owner = ownEvalServer(safe, (signal) =>
    launchOwnedWindowsServer(
      request,
      'http://127.0.0.1:1',
      async () => {
        throw new Error('receipt refused');
      },
      signal
    )
  );
  await assert.rejects(owner.ready, /receipt refused/);
  await owner.finish(false);
  await assert.rejects(access(safe.dorkHome), { code: 'ENOENT' });
});
test('native stop consuming the shared deadline grants no fresh output or channel budget', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const f = fixture({
    holdStderr: true,
    holdChannels: true,
    onStop: () => context.mock.timers.tick(KILL_GRACE_MS),
  });
  const server = await launchOwnedWindowsServer(
    { ...request, stdio: { ...request.stdio, stdin: 'ignore' } },
    'http://127.0.0.1:1',
    async () => 'C:\\approved.exe',
    undefined,
    f.protocol
  );
  const before = Date.now();
  await assert.rejects(server.kill(), /cleanup deadline expired/);
  assert.equal(Date.now() - before, KILL_GRACE_MS);
  assert.equal((await server.exited).code, null);
  assert.match((await server.exited).stderr, /exit was not observed/);
  assert.ok(f.channels.every((c) => c.signal.aborted));
  assert.equal(f.stops, 1);
});

test('already confirmed terminal and closed lanes remain disposable without a fresh stop window', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const f = fixture();
  const server = await launchOwnedWindowsServer(
    request,
    'http://127.0.0.1:1',
    async () => 'C:\\approved.exe',
    undefined,
    f.protocol
  );
  f.complete();
  assert.equal((await server.exited).code, 72);
  await new Promise((resolve) => setImmediate(resolve));
  context.mock.timers.tick(KILL_GRACE_MS);
  await server.kill();
  assert.equal(f.stops, 0);
});

test('resolver cancellation retains its home until outstanding preparation is confirmed settled', async () => {
  const root = await mkdtemp(join(tmpdir(), 'eval-resolver-test-'));
  let launches = 0;
  const protocol = {
    launch() {
      launches++;
      throw new Error('unexpected native launch');
    },
  };
  const refused = new Error('definitive helper refusal');
  try {
    let definite = '';
    await assert.rejects(
      withWindowsEvalArtifactHome(root, (home) => {
        definite = home;
        return launchOwnedWindowsServer(
          request,
          'http://127.0.0.1:1',
          async () => {
            throw refused;
          },
          undefined,
          protocol
        );
      }),
      (error) => error === refused
    );
    await assert.rejects(access(definite), { code: 'ENOENT' });
    let artifactHome = '';
    let resolveHelper;
    let started;
    const began = new Promise((resolve) => {
      started = resolve;
    });
    const controller = new globalThis.AbortController();
    const cancelled = new Error('fixture cancellation');
    const work = withWindowsEvalArtifactHome(root, (home) => {
      artifactHome = home;
      return launchOwnedWindowsServer(
        request,
        'http://127.0.0.1:1',
        async () => {
          await writeFile(join(home, 'preparation'), 'synthetic');
          started();
          return new Promise((resolve) => {
            resolveHelper = resolve;
          });
        },
        controller.signal,
        protocol
      );
    });
    await began;
    // AbortSignal.timeout is unrefed. Keep only this tiny test alive for its real bounded join.
    const keepAlive = setTimeout(() => {}, KILL_GRACE_MS + 1000);
    try {
      controller.abort(cancelled);
      await assert.rejects(
        work,
        (error) => error instanceof ServerBootCleanupError && error.errors[0] === cancelled
      );
      assert.equal(await readFile(join(artifactHome, 'preparation'), 'utf8'), 'synthetic');
      resolveHelper('C:\\approved.exe');
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(launches, 0, 'late helper completion must never create the target');
      await access(artifactHome);
    } finally {
      clearTimeout(keepAlive);
      resolveHelper?.('C:\\approved.exe');
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('cold helper preparation does not spend or renew the single native handshake budget', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const scheduled = [];
  const budgets = [];
  context.mock.method(globalThis.AbortSignal, 'timeout', (milliseconds) => {
    budgets.push({ milliseconds, at: Date.now() });
    const controller = new globalThis.AbortController();
    scheduled.push({ deadline: Date.now() + milliseconds, controller });
    return controller.signal;
  });
  const controller = new globalThis.AbortController();
  let resolveHelper;
  let began;
  const preparing = new Promise((resolve) => {
    began = resolve;
  });
  const f = fixture();
  let nativeDeadline;
  const launch = f.protocol.launch;
  f.protocol.launch = (options) => {
    nativeDeadline = options.request.deadline;
    return launch(options);
  };
  const work = launchOwnedWindowsServer(
    request,
    'http://127.0.0.1:1',
    () => {
      began();
      return new Promise((resolve) => {
        resolveHelper = resolve;
      });
    },
    controller.signal,
    f.protocol
  );
  void work.catch(() => undefined);
  let server;
  try {
    await preparing;
    context.mock.timers.tick(11_000);
    for (const entry of scheduled)
      if (entry.deadline <= Date.now())
        entry.controller.abort(new globalThis.DOMException('fixture timeout', 'TimeoutError'));
    const preparedAt = Date.now();
    resolveHelper('C:\\approved.exe');
    server = await work;
    assert.deepEqual(budgets, [{ milliseconds: 10_000, at: preparedAt }]);
    assert.equal(nativeDeadline, preparedAt + 10_000);
    assert.equal(f.stops, 0);
    assert.ok(f.channels.every((channel) => !channel.signal.aborted));
  } finally {
    resolveHelper?.('C:\\approved.exe');
    if (server) {
      f.complete();
      await server.exited;
      await new Promise((resolve) => setImmediate(resolve));
      await server.kill();
    }
    controller.abort();
  }
});
