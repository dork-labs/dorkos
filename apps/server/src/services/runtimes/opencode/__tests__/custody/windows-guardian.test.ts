import { randomBytes } from 'node:crypto';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { finished } from 'node:stream/promises';
import { setTimeout as wait } from 'node:timers/promises';
import {
  launchWindowsGuardianFromPort,
  openWindowsOwnerChannel,
} from '@dorkos/shared/windows-owner';
import { resolvePreparedWindowsGuardian } from '@dorkos/test-utils/run-custody/windows-guardian';
import { expect, inject, it } from 'vitest';
import { guardianProofSelection } from './fixtures/windows-guardian-selection.js';
import { acquireWorkerCustody } from './worker.js';
import type {} from './global-setup.js';

const selected = process.platform === 'win32' && guardianProofSelection(process.env);

async function bounded<T>(work: Promise<T>, ms: number): Promise<T> {
  const timer = new AbortController();
  try {
    return await Promise.race([
      work,
      wait(ms, undefined, { signal: timer.signal }).then(() => {
        throw new Error('Windows guardian proof timed out');
      }),
    ]);
  } finally {
    timer.abort();
  }
}

async function joinProof(
  native: ReturnType<typeof launchWindowsGuardianFromPort> | undefined,
  scope: ReturnType<typeof openWindowsOwnerChannel> | undefined,
  worker: { close(): Promise<void> }
) {
  const results = await bounded(
    Promise.allSettled([native?.stop(), scope?.closed, worker.close()]),
    6000
  );
  const failures = results.flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : []
  );
  const [stop] = results;
  if (
    stop.status === 'fulfilled' &&
    stop.value &&
    (stop.value.cleanupError !== 0 || (stop.value.acquired && !stop.value.joined))
  )
    failures.push(new Error('Windows Job cleanup unconfirmed'));
  if (failures.length) throw new AggregateError(failures, 'Windows guardian proof cleanup failed');
}

it.runIf(!!selected).for(['main', 'scope'] as const)(
  'joins a Windows Job when the %s connection closes',
  { timeout: 45_000 },
  async (role, { signal }) => {
    if (!selected) throw new Error('Missing prepared Windows guardian proof');
    const helper = await resolvePreparedWindowsGuardian(selected.guardian);
    const deadline = Date.now() + 15_000;
    const attemptId = randomBytes(16).toString('hex');
    // Keep the scope pipe independent of broker cancellation. This test
    // deliberately closes exactly one owner while the other remains alive.
    const worker = await acquireWorkerCustody({
      provided: inject('openCodeCustody'),
      admitted: true,
      scopeId: attemptId,
      deadline,
      signal,
      loadInboxes: selected.loadInboxes,
      async connect(reply) {
        if (reply.transport !== undefined) throw new Error('Unexpected guardian transport');
        return { reply, close() {} };
      },
    });
    const { endpointId: scopeId, token } = worker.channel.reply;
    const binding = {
      scopeId,
      attemptId,
      mainCapability: Buffer.from(token, 'hex'),
      scopeCapability: randomBytes(32),
    };
    const owner = new AbortController();
    let root: string | undefined;
    let native: ReturnType<typeof launchWindowsGuardianFromPort> | undefined;
    let scope: ReturnType<typeof openWindowsOwnerChannel> | undefined;
    try {
      root = await mkdtemp(join(tmpdir(), 'vitest-guardian-'));
      signal.throwIfAborted();
      native = launchWindowsGuardianFromPort({
        helper,
        binding,
        request: {
          executable: process.execPath,
          cwd: root,
          deadline,
          argv: ['-e', 'console.log(process.pid); setTimeout(() => process.exit(38), 20000)'],
          env: {
            SystemRoot: process.env.SystemRoot,
            HOME: root,
            USERPROFILE: root,
            TEMP: root,
            TMP: root,
            DORK_HOME: join(root, '.dork'),
            CLAUDE_CONFIG_DIR: join(root, '.claude'),
            DORKOS_TEST_RUNTIME: 'true',
          },
          stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
        },
      });
      if (!native.stdout || !native.stderr) throw new Error('Missing guardian output');
      const stdout = native.stdout;
      const stderr = native.stderr;
      const drained = Promise.all([finished(stdout), finished(stderr)]);
      void drained.catch(() => undefined);
      stderr.resume();
      if (!(await bounded(native.ready, 15000))) throw new Error('Guardian did not start');
      scope = openWindowsOwnerChannel({
        role: 'scope',
        scopeId,
        attemptId,
        capability: binding.scopeCapability,
        signal: AbortSignal.any([owner.signal, signal]),
      });
      const [identity, confirmed] = await bounded(
        Promise.all([native.spawned, scope.confirmed]),
        Math.max(0, deadline - Date.now())
      );
      expect(confirmed).toBe(true);
      expect(identity?.executable).toBe(process.execPath);
      if (!identity || identity.pid <= 0) throw new Error('Missing Windows child');
      const lines = createInterface({ input: stdout });
      try {
        const data = await bounded(lines[Symbol.asyncIterator]().next(), 3000);
        expect(data.value).toBe(String(identity.pid));
      } finally {
        lines.close();
        stdout.resume();
      }
      if (role === 'main') await worker.close();
      else await bounded(scope.close(), 5000);
      const [terminal] = await bounded(Promise.all([native.terminal, drained]), 5000);
      expect(terminal).toMatchObject({
        outcome: role + '-owner-lost',
        acquired: true,
        resumed: true,
        joined: true,
        cleanupError: 0,
        code: 1223,
      });
    } finally {
      binding.mainCapability.fill(0);
      binding.scopeCapability.fill(0);
      owner.abort();
      await joinProof(native, scope, worker);
      if (root) await rmdir(root);
    }
  }
);
