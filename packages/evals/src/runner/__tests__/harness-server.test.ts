/**
 * In-process harness server: boots a real DorkOS server against a sandbox
 * `DORK_HOME`, serves `GET /api/health` (200), and frees its port on
 * `dispose()`. This proves the additive `@dorkos/server/harness-boot` export
 * path — `bootInProcessTestServer()` wiring the config store, sandbox DB,
 * session-event store, and a default `TestModeRuntime` — plus the `listen(0)`
 * bind a real driven turn needs.
 *
 * Also pins the PR #331 hardening: `dispose()` restores the `process.env` the
 * boot mutated (`DORK_HOME`, `DORKOS_TEST_RUNTIME`) — a prior value is put back,
 * a prior-unset var is deleted again — so a torn-down server never leaves the
 * env pointing at its deleted sandbox.
 */
import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { createSandbox, type Sandbox } from '../sandbox.js';
import {
  startInProcessServer,
  startChildProcessServer,
  DEFAULT_CHEAP_MODEL,
  type HarnessServer,
} from '../harness-server.js';
import type { IsolationLauncher, ServerExit, ServerLaunchSpec } from '../isolation/index.js';
import { driveTurn } from '../drive.js';
import { ownEvalServer } from '../eval-server.js';

// The env-restoration test necessarily reads and writes process.env directly to
// assert the harness's own env bookkeeping; the app's env.ts indirection does
// not apply here. Centralize those touches behind this disabled block.
/* eslint-disable no-restricted-syntax -- this test asserts process.env restoration directly */
function readEnv(key: string): string | undefined {
  return process.env[key];
}
function writeEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
/* eslint-enable no-restricted-syntax */

let server: HarnessServer | undefined;
let sandbox: Sandbox | undefined;
/** Throwaway HTTP servers a test spun up; closed after each test. */
let scratchServers: http.Server[] = [];

afterEach(async () => {
  await server?.dispose();
  await sandbox?.cleanup();
  await Promise.all(
    scratchServers.map((s) => new Promise<void>((resolve) => s.close(() => resolve())))
  );
  scratchServers = [];
  server = undefined;
  sandbox = undefined;
});

/** A stub launched-server that stands in for a real credentialed boot (no process spawned). */
function fakeLaunched(
  baseUrl: string,
  opts: { exited?: Promise<ServerExit>; onKill?: () => void } = {}
): {
  launcher: IsolationLauncher;
  spec: () => ServerLaunchSpec | undefined;
  killed: () => boolean;
} {
  let killed = false;
  let captured: ServerLaunchSpec | undefined;
  const launcher: IsolationLauncher = {
    id: 'fake',
    launch: async (s) => {
      captured = s;
      return {
        baseUrl,
        kill: async () => {
          killed = true;
          opts.onKill?.();
        },
        exited: opts.exited ?? new Promise<ServerExit>(() => {}),
      };
    },
  };
  return { launcher, spec: () => captured, killed: () => killed };
}

/** A throwaway server that answers `GET /api/health` with 200 (a healthy stand-in). */
async function startHealthyServer(): Promise<string> {
  const s = http.createServer((req, res) => {
    if ((req.url ?? '').endsWith('/api/health')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  scratchServers.push(s);
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}

/** Bind then release a port so nothing listens there — a connect yields ECONNREFUSED. */
async function closedBaseUrl(): Promise<string> {
  const s = http.createServer();
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
  const { port } = s.address() as AddressInfo;
  await new Promise<void>((resolve) => s.close(() => resolve()));
  return `http://127.0.0.1:${port}`;
}

describe('startInProcessServer', () => {
  it('boots against the sandbox DORK_HOME and serves GET /api/health with 200', async () => {
    sandbox = await createSandbox();
    server = await startInProcessServer({ dorkHome: sandbox.dorkHome });

    expect(server.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(server.dorkHome).toBe(sandbox.dorkHome);

    const res = await fetch(`${server.baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string };
    expect(body.status).toBe('ok');
  });

  it('dispose() frees the port so a fresh server can bind and respond', async () => {
    sandbox = await createSandbox();
    const first = await startInProcessServer({ dorkHome: sandbox.dorkHome });
    const url = `${first.baseUrl}/api/health`;
    expect((await fetch(url)).status).toBe(200);

    await first.dispose();

    // After dispose the socket is gone — a fetch to the freed port must fail.
    await expect(fetch(url)).rejects.toThrow();

    // And a brand-new server binds a fresh port and answers.
    server = await startInProcessServer({ dorkHome: sandbox.dorkHome });
    expect((await fetch(`${server.baseUrl}/api/health`)).status).toBe(200);
  });

  it('dispose() restores process.env: a prior value is put back and a prior-unset var is deleted', async () => {
    const priorDorkHome = readEnv('DORK_HOME');
    const priorTestRuntime = readEnv('DORKOS_TEST_RUNTIME');
    try {
      // Prior state: DORK_HOME holds a sentinel; DORKOS_TEST_RUNTIME is unset.
      writeEnv('DORK_HOME', '/prior/dork-home');
      writeEnv('DORKOS_TEST_RUNTIME', undefined);

      sandbox = await createSandbox();
      const booted = await startInProcessServer({ dorkHome: sandbox.dorkHome });

      // While booted, the boot env points at the sandbox.
      expect(readEnv('DORK_HOME')).toBe(sandbox.dorkHome);
      expect(readEnv('DORKOS_TEST_RUNTIME')).toBe('true');

      await booted.dispose();

      // After dispose: the prior value is restored and the prior-unset var is gone.
      expect(readEnv('DORK_HOME')).toBe('/prior/dork-home');
      expect(readEnv('DORKOS_TEST_RUNTIME')).toBeUndefined();
    } finally {
      // Fully restore the ambient env so no other test inherits the sentinel.
      writeEnv('DORK_HOME', priorDorkHome);
      writeEnv('DORKOS_TEST_RUNTIME', priorTestRuntime);
    }
  });
});

describe('startChildProcessServer (isolation seam)', () => {
  it('allocates a port, launches through the injected launcher, polls to health, and dispose() kills it', async () => {
    const baseUrl = await startHealthyServer();
    const fake = fakeLaunched(baseUrl);

    const booted = await startChildProcessServer({
      dorkHome: '/tmp/sandbox-dork',
      env: { ANTHROPIC_API_KEY: 'sk-test' },
      launcher: fake.launcher,
      readyTimeoutMs: 5_000,
    });

    expect(booted.baseUrl).toBe(baseUrl);
    expect(booted.dorkHome).toBe('/tmp/sandbox-dork');
    // The launch spec carried the sandbox, a pre-allocated port, and the
    // credentialed env (the key + the cheap default model).
    const spec = fake.spec();
    expect(spec?.dorkHome).toBe('/tmp/sandbox-dork');
    expect(spec?.host).toBe('127.0.0.1');
    expect(spec?.port).toBeGreaterThan(0);
    expect(spec?.env.ANTHROPIC_API_KEY).toBe('sk-test');
    expect(spec?.env.ANTHROPIC_MODEL).toBe(DEFAULT_CHEAP_MODEL);

    const stopped = booted.dispose();
    expect(booted.dispose()).toBe(stopped);
    await stopped;
    expect(fake.killed()).toBe(true);
  });

  it('stops a server interrupted during a pending health request', async () => {
    const controller = new AbortController();
    const s = http.createServer((_req, res) => {
      controller.abort();
      res.end();
    });
    scratchServers.push(s);
    await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
    const fake = fakeLaunched(`http://127.0.0.1:${(s.address() as AddressInfo).port}`);
    const boot = startChildProcessServer({
      dorkHome: '/tmp/sandbox-dork',
      signal: controller.signal,
      launcher: fake.launcher,
    });

    await expect(boot).rejects.toMatchObject({ name: 'AbortError' });
    expect(fake.spec()?.signal).toBe(controller.signal);
    expect(fake.killed()).toBe(true);
  });

  it.each(['timeout', 'exit'])('interrupts a pending health request on %s', async (reason) => {
    let reportExit!: (exit: ServerExit) => void;
    const exited = new Promise<ServerExit>((resolve) => {
      reportExit = resolve;
    });
    let requested = false;
    let replied = false;
    const s = http.createServer((_req, res) => {
      requested = true;
      if (reason === 'exit') reportExit({ code: 17, signal: null, stderr: 'final line' });
      // A late 200 must not revive an expired or already exited server.
      const late = setTimeout(() => {
        replied = true;
        res.end('late');
      }, 1_500);
      res.once('close', () => clearTimeout(late));
    });
    scratchServers.push(s);
    await new Promise<void>((listening) => s.listen(0, '127.0.0.1', listening));
    const fake = fakeLaunched(`http://127.0.0.1:${(s.address() as AddressInfo).port}`, { exited });
    const boot = startChildProcessServer({
      dorkHome: '/tmp/sandbox-dork',
      launcher: fake.launcher,
      readyTimeoutMs: reason === 'exit' ? 5_000 : 500,
    });
    await expect(boot).rejects.toThrow(
      reason === 'exit'
        ? /code=17, signal=null.*\nfinal line/
        : /did not become healthy within 500ms/
    );
    expect(requested).toBe(true);
    expect(replied).toBe(false);
    expect(fake.killed()).toBe(true);
  });

  it.each([false, true])(
    'joins a pending boot before sandbox cleanup (stop failed: %s)',
    async (stopFailed) => {
      const home = (sandbox = await createSandbox({ retainOnFailure: false }));
      const fake = fakeLaunched(await startHealthyServer());
      let stopping: Promise<void> | undefined;
      let stops = 0;
      let sandboxPresentAtStop = false;
      const owner = ownEvalServer(home, (signal) =>
        startChildProcessServer({
          dorkHome: home.dorkHome,
          signal,
          launcher: {
            id: 'child-process',
            async launch(spec) {
              const child = await fake.launcher.launch(spec);
              stopping = owner.interrupt();
              return {
                ...child,
                async kill() {
                  stops++;
                  await child.kill();
                  sandboxPresentAtStop = existsSync(home.dorkHome);
                  if (stopFailed) throw new Error('Stop unconfirmed');
                },
              };
            },
          },
        })
      );
      await expect(owner.ready).rejects.toThrow(/aborted/i);
      if (stopFailed) await expect(owner.ready).rejects.toThrow('Stop unconfirmed');
      await Promise.all([stopping, owner.finish(true)]);
      expect(stops).toBe(1);
      expect(sandboxPresentAtStop).toBe(true);
      expect(existsSync(home.dorkHome)).toBe(stopFailed);
    }
  );

  it('retains a failed boot with both errors if shutdown is unconfirmed', async () => {
    const home = (sandbox = await createSandbox({ retainOnFailure: false }));
    const stopError = new Error('Stop unconfirmed');
    const fake = fakeLaunched('http://127.0.0.1:1', {
      onKill() {
        throw stopError;
      },
    });
    const owner = ownEvalServer(home, (signal) =>
      startChildProcessServer({
        dorkHome: home.dorkHome,
        launcher: fake.launcher,
        readyTimeoutMs: 0,
        signal,
      })
    );
    await expect(owner.ready).rejects.toMatchObject({
      errors: [expect.objectContaining({ message: expect.stringContaining('healthy') }), stopError],
    });
    await expect(owner.finish(true)).resolves.toBe(true);
    expect(existsSync(home.dorkHome)).toBe(true);
  });

  it('passes an explicit model through as ANTHROPIC_MODEL', async () => {
    const baseUrl = await startHealthyServer();
    const fake = fakeLaunched(baseUrl);

    const booted = await startChildProcessServer({
      dorkHome: '/tmp/sandbox-dork',
      model: 'claude-sonnet-4-5',
      launcher: fake.launcher,
      readyTimeoutMs: 5_000,
    });
    expect(fake.spec()?.env.ANTHROPIC_MODEL).toBe('claude-sonnet-4-5');
    await booted.dispose();
  });

  it('injects no ANTHROPIC_MODEL on a Codex boot, so the sandbox names no model that did not answer', async () => {
    // `ANTHROPIC_MODEL` is claude-code's selector and nothing else's. The codex
    // environment projection strips it (`runtime-environment-catalog.ts`), so
    // setting it here would leave a Haiku id in a retained sandbox that no code
    // read and every reader would be misled by — the environment half of the
    // same defect that put `claude-haiku-4-5` in a Codex run's `results.json`
    // (DOR-2207).
    const baseUrl = await startHealthyServer();
    const fake = fakeLaunched(baseUrl);

    const booted = await startChildProcessServer({
      dorkHome: '/tmp/sandbox-dork',
      runtime: 'codex',
      model: DEFAULT_CHEAP_MODEL,
      env: { ANTHROPIC_API_KEY: 'sk-test' },
      launcher: fake.launcher,
      readyTimeoutMs: 5_000,
    });

    expect(fake.spec()?.env.ANTHROPIC_MODEL).toBeUndefined();
    // The credential still travels: this is about the model selector alone.
    expect(fake.spec()?.env.ANTHROPIC_API_KEY).toBe('sk-test');
    await booted.dispose();
  });

  it('rejects — and kills the launch — when the server exits before becoming healthy', async () => {
    const baseUrl = await closedBaseUrl();
    const exit: ServerExit = { code: 1, signal: null, stderr: '' };
    const fake = fakeLaunched(baseUrl, {
      exited: Promise.resolve(exit),
      onKill() {
        exit.stderr = 'last line';
      },
    });

    await expect(
      startChildProcessServer({
        dorkHome: '/tmp/x',
        env: { ANTHROPIC_API_KEY: 'k' },
        launcher: fake.launcher,
        readyTimeoutMs: 3_000,
      })
    ).rejects.toThrow(/exited before becoming healthy .*\nlast line/);
    // A failed boot must still tear the launch down — no leaked process/port.
    expect(fake.killed()).toBe(true);
  });

  it('rejects — and kills the launch — when health never goes green within the budget', async () => {
    const baseUrl = await closedBaseUrl();
    const fake = fakeLaunched(baseUrl);

    await expect(
      startChildProcessServer({
        dorkHome: '/tmp/x',
        env: { ANTHROPIC_API_KEY: 'k' },
        launcher: fake.launcher,
        readyTimeoutMs: 300,
      })
    ).rejects.toThrow(/did not become healthy/);
    expect(fake.killed()).toBe(true);
  });
});

// THE ONE TEST IN THIS PACKAGE THAT SPENDS REAL MONEY. It boots the real server
// from its TS source (via tsx) and drives a real prompt to a terminal `done`, so
// running it is a billed model turn. Everything else in `packages/evals` is unit
// tests over injected seams.
//
// It needs TWO things, and a key alone is deliberately not enough:
//
//   DORKOS_EVALS_CREDENTIALED=1 ANTHROPIC_API_KEY=sk-… \
//     pnpm vitest run packages/evals/src/runner/__tests__/harness-server.test.ts
//
// The flag is the fix for a real hole. Gating on the key alone reads as explicit
// only if you assume nobody has `ANTHROPIC_API_KEY` exported already — and plenty
// of people do, because half the toolchain wants it. An ambient key in a shell
// profile is not a person asking to spend money, and "spending has to be
// something a person asked for" is what this gate claimed to enforce all along.
// `describe.skipIf` also reads its condition at MODULE scope, so no other file's
// `vi.stubEnv` can blank it: this expression is the entire defense.
//
// What kept it from firing was luck plus an accident. `turbo.json` lists no
// `ANTHROPIC_API_KEY` in `globalPassThroughEnv` and the `test` task declares no
// `passThroughEnv`, so turbo runs strict and strips the key — `pnpm test`, `pnpm
// verify`, pre-push and CI never see it. But `pnpm --filter @dorkos/evals test`
// does no such filtering, and neither does a bare `pnpm vitest run`, which
// reached this file the moment `packages/evals` joined the root project list
// (DOR-670). Two of those three paths were already open on a keyed machine.
//
// The key was never even the thing that paid. `ChildProcessLauncher` spreads
// `...process.env`, so the child inherits PATH and HOME and finds the machine's
// own `claude` sign-in — deliberately; that inheritance is how the local-
// credential path works at all. Measured while adding this gate: with a
// deliberately invalid `ANTHROPIC_API_KEY`, the old condition still armed and the
// test still drove a real turn to `done` in 7.45s, billed to the sign-in.
//
// Two consequences follow. Setting a bogus key is NOT a safe way to run this
// file. And the gate cannot move to `resolveModelCredential()`, which accepts
// that sign-in outright and would arm this test for anyone merely logged in to
// `claude`. The key stays in the condition as a second deliberate act, not as
// the payment instrument.
//
// No CI job runs this today: check-evals.yml's credentialed tier invokes `bin/evals.ts`,
// not vitest, and no workflow runs vitest with a model credential in scope. A job
// that ever wants this test must set both variables.
// eslint-disable-next-line no-restricted-syntax -- the opt-in flag is the gate itself.
const CREDENTIALED_OPT_IN = process.env.DORKOS_EVALS_CREDENTIALED === '1';
// eslint-disable-next-line no-restricted-syntax -- gating on the real credentialed secret is the whole point of this test.
const HAS_ANTHROPIC_KEY = !!process.env.ANTHROPIC_API_KEY;

describe.skipIf(!CREDENTIALED_OPT_IN || !HAS_ANTHROPIC_KEY)(
  'startChildProcessServer (credentialed, real)',
  () => {
    it('boots the real server as a child process and drives a trivial prompt to a terminal done', async () => {
      sandbox = await createSandbox();
      // eslint-disable-next-line no-restricted-syntax -- the gated test reads the real secret to pass it to the credentialed boot.
      const apiKey = process.env.ANTHROPIC_API_KEY ?? '';
      server = await startChildProcessServer({
        dorkHome: sandbox.dorkHome,
        env: { ANTHROPIC_API_KEY: apiKey },
      });

      const res = await driveTurn({
        baseUrl: server.baseUrl,
        sessionId: randomUUID(),
        content: 'Reply with the single word: pong.',
        cwd: sandbox.projectCwd,
        timeoutMs: 90_000,
      });

      expect(res.outcome).toBe('done');
    }, 180_000);
  }
);
