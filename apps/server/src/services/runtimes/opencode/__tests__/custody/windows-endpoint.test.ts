import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { guardianProofSelection } from './fixtures/windows-guardian-selection.js';
import { openCustodyGeneration } from './run-main.js';
import { ownerConfirmation, windowsMainEndpoint } from './windows-endpoint.js';
import { acquireWorkerCustody } from './worker.js';

type Open = NonNullable<Parameters<typeof windowsMainEndpoint>[0]>;

function refused(code: string) {
  const closed = Promise.reject<void>(Object.assign(new Error('Pipe unavailable'), { code }));
  void closed.catch(() => undefined);
  return {
    admitted: Promise.resolve(false),
    confirmed: Promise.resolve(false),
    closed,
    close: () => closed,
  };
}

it('requires explicit independent artifacts and excludes the disposable observer', () => {
  const env = {
    DORKOS_TEST_WINDOWS_GUARDIAN_PROOF: tmpdir(),
    DORKOS_TEST_WINDOWS_PROOF_INBOX_SHA256: 'a'.repeat(64),
    DORKOS_TEST_CUSTODY_WINDOWS_MANIFEST_SHA256: 'b'.repeat(64),
  };
  expect(guardianProofSelection({})).toBeUndefined();
  expect(guardianProofSelection(env)?.guardian).toBe(
    env.DORKOS_TEST_CUSTODY_WINDOWS_MANIFEST_SHA256
  );
  expect(() =>
    guardianProofSelection({ ...env, DORKOS_TEST_WINDOWS_VITEST_CUSTODY_PROOF: '{}' })
  ).toThrow(/separate/);
  expect(() =>
    guardianProofSelection({ ...env, DORKOS_TEST_WINDOWS_PROOF_INBOX_SHA256: '' })
  ).toThrow(/separate/);
});

it.skipIf(process.platform === 'win32')(
  'publishes before startup and retires the main pipe on worker cancellation',
  async ({ signal }) => {
    const scopeId = '3'.repeat(32);
    const started = ownerConfirmation();
    const closed = ownerConfirmation();
    const open = vi
      .fn<Open>(({ signal }) => {
        signal.addEventListener('abort', () => closed.resolve(), { once: true });
        const confirmed = started.promise.then(() => true);
        return {
          admitted: confirmed,
          confirmed,
          closed: closed.promise,
          close: () => closed.promise,
        };
      })
      .mockImplementationOnce(() => refused('ENOENT'));
    const connected = ownerConfirmation();
    const endpoint = windowsMainEndpoint(open);
    const generation = await openCustodyGeneration(tmpdir(), '4'.repeat(32), async (...args) => {
      const main = await endpoint(...args);
      void main.scopeConnected.then(() => connected.resolve());
      return main;
    });
    try {
      const worker = await acquireWorkerCustody({
        provided: generation.provided,
        admitted: true,
        signal,
        scopeId,
        deadline: Date.now() + 3000,
        async connect(reply) {
          started.resolve();
          await connected.promise;
          return { reply, close() {} };
        },
      });
      try {
        expect(open).toHaveBeenCalledTimes(2);
        const [binding] = open.mock.calls[1]!;
        const { reply } = worker.channel;
        expect(binding.role).toBe('main');
        expect(binding.attemptId).toBe(scopeId);
        expect(binding.scopeId).toBe(reply.endpointId);
        expect(binding.capability.toString('hex') === reply.token).toBe(true);
        expect(binding.signal.aborted).toBe(false);
      } finally {
        await worker.close();
      }
      await closed.promise;
    } finally {
      expect(await generation.stop()).toBe('closed');
    }
  }
);

it('never retries a denied pipe or hides its failed join', async ({ signal }) => {
  const open = vi.fn<Open>(() => refused('EACCES'));
  const endpoint = windowsMainEndpoint(open);
  const request = {
    kind: 'acquire' as const,
    requestId: '1'.repeat(32),
    scopeId: '2'.repeat(32),
    deadline: Date.now() + 3000,
  };
  await expect(endpoint({ ...request, deadline: null }, signal)).rejects.toThrow(/deadline/);
  const main = await endpoint(request, signal);
  await expect(main.scopeEnded).rejects.toThrow(/Pipe unavailable/);
  expect(await main.join(Date.now() + 1000)).toBe('cleanup-uncertain');
  expect(open).toHaveBeenCalledTimes(1);
});
