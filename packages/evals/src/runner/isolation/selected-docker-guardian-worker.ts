import process from 'node:process';
import { SelectedDockerCustody, type DockerCustodyCleanup } from './selected-docker-custody.js';
import { selectDockerCustody, type LocalDockerWorkload } from './selected-docker-engine-read.js';
import { localDockerEngineDial, pinnedDockerCliEngineDial } from './selected-docker-engine-wire.js';
import { resolveLocalDockerAddress, type DockerLocalAddress } from './selected-docker-endpoint.js';
import { recoverSelectedImage } from './selected-docker-pull.js';
import type { GuardianReport, GuardianRequest } from './selected-docker-guardian.js';

const main = new AbortController();
const scope = new AbortController();
const owners = AbortSignal.any([main.signal, scope.signal]);
let custody: SelectedDockerCustody<LocalDockerWorkload> | undefined;
let selecting: Promise<void> | undefined;
let disposal: Promise<void> | undefined;

function report(value: GuardianReport) {
  if (!process.connected) return Promise.resolve();
  return new Promise<void>((resolve) => process.send?.(value, () => resolve()));
}

function stop(retain: boolean) {
  disposal ??= (async () => {
    // A pre-acquisition stop cancels selection. After acquisition, custody
    // independently reconciles any in-flight operation before reporting.
    if (!custody) scope.abort();
    try {
      await selecting;
      const result: DockerCustodyCleanup = custody
        ? await custody.stopAndJoin({ retain })
        : { kind: 'never-acquired' };
      await report({ kind: 'cleanup', result });
    } catch {
      await report({
        kind: 'cleanup',
        result: { kind: 'cleanup-uncertain', reason: 'daemon-unavailable' },
      });
    } finally {
      process.stdin.destroy();
      if (process.connected) process.disconnect?.();
    }
  })();
  return disposal;
}

async function start(request: Extract<GuardianRequest, { kind: 'start' }>) {
  const { pin, runId, workload, cliPlan } = request;
  // The parent's exact local address comes through its inherited channel.
  const localEndpoint = {
    apiVersion: request.localApiVersion,
    async useLocalAddress<T>(signal: AbortSignal, read: (address: DockerLocalAddress) => T) {
      signal.throwIfAborted();
      const address = resolveLocalDockerAddress(pin.endpointIdentity);
      if (!address) throw new Error('Docker guardian requires a local IPC address.');
      return read(address);
    },
  };
  try {
    if (cliPlan && cliPlan.engineHost !== pin.endpointIdentity)
      throw new Error('Docker guardian received a different endpoint.');
    const dial = cliPlan
      ? pinnedDockerCliEngineDial(cliPlan)
      : localDockerEngineDial(localEndpoint);
    selecting = selectDockerCustody(dial, owners, cliPlan?.platform).then(
      (selected) => {
        if (
          selected.pin.endpointIdentity === pin.endpointIdentity &&
          selected.pin.daemonIdentity === pin.daemonIdentity
        )
          custody = new SelectedDockerCustody({
            pin,
            transport: selected.transport,
            recoverMissingImage:
              cliPlan && request.pullIfMissing ? recoverSelectedImage(cliPlan) : undefined,
            runId,
            main: main.signal,
            scope: scope.signal,
          });
      },
      () => {}
    );
    await selecting;
    if (!custody || owners.aborted) throw new Error('Docker eval guardian is closed.');
    const result = await custody.start(workload);
    await report({
      kind: 'launch',
      result,
      ...(result.kind === 'running'
        ? { container: custody.ownedContainer(result.containerId) }
        : {}),
    });
    if (result.kind === 'not-started') await stop(false);
  } catch {
    await report({
      kind: 'launch',
      result: { kind: 'not-started', reason: 'daemon-unavailable' },
    });
    await stop(false);
  }
}

process.on('message', (message: GuardianRequest) => {
  if (message.kind === 'start') {
    if (!selecting && !disposal) void start(message);
  } else if (message.kind === 'stop') {
    void stop(message.retain);
  }
});
process.once('disconnect', () => {
  main.abort();
  void stop(false);
});
function closeScope() {
  scope.abort();
  void stop(false);
}
process.stdin.once('end', closeScope);
process.stdin.once('error', closeScope);
process.stdin.resume();
