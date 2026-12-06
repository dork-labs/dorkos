/** Opt-in stock Windows Vitest proof. Neither owner receives launch data. */
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { isAbsolute } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { loadWindowsInboxAddon } from '@dorkos/test-utils/run-custody/windows-inbox-artifact';
import { createCustodySetup } from '../global-setup.js';
import type { ConnectionDescriptor } from '../metadata.js';
import { createWindowsCustodyInboxes } from '../windows-inbox.js';
import { openFixtureOwner } from './windows-vitest-owner.mjs';

interface ProofSelection {
  directory: string;
  manifestSha256: string;
  observerPort: number;
  holdWorkerMs?: number;
}

/** Read the options for this disposable proof, with no ambient fallback. */
export function windowsVitestProofSelection(raw: string): ProofSelection {
  let selection: Partial<ProofSelection> | null;
  try {
    selection = JSON.parse(raw) as Partial<ProofSelection> | null;
  } catch (error) {
    throw new Error('Invalid Windows Vitest custody proof selection', { cause: error });
  }
  if (
    !selection ||
    typeof selection.directory !== 'string' ||
    !isAbsolute(selection.directory) ||
    typeof selection.manifestSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(selection.manifestSha256) ||
    typeof selection.observerPort !== 'number' ||
    !Number.isInteger(selection.observerPort) ||
    selection.observerPort < 1 ||
    selection.observerPort > 65535 ||
    (selection.holdWorkerMs !== undefined &&
      (!Number.isSafeInteger(selection.holdWorkerMs) ||
        selection.holdWorkerMs < 1 ||
        selection.holdWorkerMs > 15_000))
  )
    throw new Error('Invalid Windows Vitest custody proof selection');
  return {
    directory: selection.directory,
    manifestSha256: selection.manifestSha256,
    observerPort: selection.observerPort,
    holdWorkerMs: selection.holdWorkerMs,
  };
}

/** Load the prepared inbox for this process. The worker calls this after its gate. */
export async function loadWindowsVitestProofInboxes(selection: ProofSelection) {
  const { directory, manifestSha256 } = selection;
  return createWindowsCustodyInboxes(await loadWindowsInboxAddon({ directory, manifestSha256 }));
}

/** Compose the ordinary run-main lifecycle with a verified inbox and lazy fixture endpoint. */
export async function createWindowsVitestProofSetup(selection: ProofSelection) {
  const inboxes = await loadWindowsVitestProofInboxes(selection);
  return createCustodySetup(
    async (_request, signal) => {
      const endpointId = randomBytes(16).toString('hex');
      const owner = openFixtureOwner(selection.observerPort, endpointId, 'main', signal);
      if (!(await owner.ready)) {
        await owner.close();
        throw new Error('Windows Vitest main fixture did not connect');
      }
      return {
        connection: { endpointId, token: randomBytes(32).toString('hex') },
        scopeConnected: owner.scopeConnected,
        scopeEnded: owner.scopeEnded,
        closeMain: () => {
          void owner.close();
        },
        async join() {
          await owner.closed;
          return 'closed';
        },
      };
    },
    undefined,
    undefined,
    inboxes
  );
}

/** Open only the worker half of the disposable endpoint. */
export async function connectWindowsVitestProofWorker(
  selection: ProofSelection,
  reply: ConnectionDescriptor,
  signal: AbortSignal
) {
  if (reply.transport !== undefined) throw new Error('Expected a Windows Vitest fixture route');
  const owner = openFixtureOwner(selection.observerPort, reply.endpointId, 'scope', signal);
  if (!(await owner.ready)) {
    await owner.close();
    throw new Error('Windows Vitest worker fixture did not connect');
  }
  return { ...owner, endpointId: reply.endpointId };
}

/** This exact fixture worker acknowledges its retained wait handle before its hold. */
export async function confirmWindowsVitestWorkerObserver(
  endpointId: string,
  deadline: number,
  owner: AbortSignal
) {
  if (!/^[a-f0-9]{32}$/.test(endpointId)) throw new Error('Invalid worker observer endpoint');
  const signal = AbortSignal.any([owner, AbortSignal.timeout(Math.max(0, deadline - Date.now()))]);
  const pipe = String.raw`\\.\pipe\dorkos-run-custody-${endpointId}-scope`;
  while (true) {
    signal.throwIfAborted();
    const socket = createConnection(pipe);
    let connected = false;
    try {
      await once(socket, 'connect', { signal });
      connected = true;
      const answer = once(socket, 'data', { signal });
      socket.write(Buffer.of(1));
      const [bytes]: unknown[] = await answer;
      if (!Buffer.isBuffer(bytes) || bytes.length !== 1 || bytes[0] !== 2)
        throw new Error('The Windows Vitest worker observer did not acknowledge the handle');
      return;
    } catch (error) {
      if (connected || !(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
        throw error;
    } finally {
      socket.destroy();
    }
    await wait(25, undefined, { signal });
  }
}
