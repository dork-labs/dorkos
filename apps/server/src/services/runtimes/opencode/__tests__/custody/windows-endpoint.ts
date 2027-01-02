import { randomBytes } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { openWindowsOwnerChannel } from '@dorkos/shared/windows-owner';
import type { OpenCustodyEndpoint } from './run-main.js';

/** One confirmation that the owner or its test peer can publish later. */
export function ownerConfirmation() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * The worker needs the authenticated reply before it can launch the guardian.
 * Publish immediately and let the broker bound the connection by the original
 * deadline. Only a missing pipe before admission is a startup race.
 */
export function windowsMainEndpoint(open = openWindowsOwnerChannel): OpenCustodyEndpoint {
  return async (request, signal) => {
    signal.throwIfAborted();
    const deadline = request.deadline;
    if (deadline === null || deadline <= Date.now())
      throw new Error('Windows custody requires a current startup deadline');
    // Use a new pipe name chosen by main, independent of the reusable worker scope.
    const endpointId = randomBytes(16).toString('hex');
    const capability = randomBytes(32);
    const connection = { endpointId, token: capability.toString('hex') };
    const stop = new AbortController();
    const owner = AbortSignal.any([signal, stop.signal]);
    const connected = ownerConfirmation();

    async function observe(deadline: number) {
      while (!owner.aborted && Date.now() < deadline) {
        const peer = open({
          role: 'main',
          scopeId: endpointId,
          attemptId: request.scopeId,
          capability,
          signal: owner,
        });
        const confirmed = await peer.confirmed;
        if (confirmed) connected.resolve();
        try {
          await peer.closed;
          return;
        } catch (error) {
          if (
            confirmed ||
            (await peer.admitted) ||
            (error as NodeJS.ErrnoException).code !== 'ENOENT'
          )
            throw error;
        }
        if (!owner.aborted)
          await wait(Math.min(25, Math.max(0, deadline - Date.now())), undefined, {
            signal: owner,
          }).catch((error) => {
            if (!owner.aborted) throw error;
          });
      }
    }

    const ended = observe(deadline).finally(() => capability.fill(0));
    // An early disconnect settles the broker's scopeEnded race. A transport
    // failure must also survive until teardown, even if the reply was withdrawn.
    void ended.catch(() => undefined);
    return {
      connection,
      scopeConnected: connected.promise,
      scopeEnded: ended,
      closeMain: () => stop.abort(),
      async join() {
        return ended.then(
          () => 'closed' as const,
          () => 'cleanup-uncertain' as const
        );
      },
    };
  };
}
