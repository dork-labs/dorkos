import { randomUUID } from 'node:crypto';
import { ServerBootCleanupError } from '../eval-server.js';
import { onInterrupt } from '../interrupt.js';
import {
  CONTAINER_LIMITS,
  CONTAINER_SANDBOX_ROOT,
  dockerServerInputs,
  LOG_TAIL_BYTES,
} from './docker-workload.js';
import { relayCeilingFor, startNetnsProxy, type NetnsProxy } from './netns-proxy.js';
import {
  selectCurrentDockerEndpoint,
  type SelectedDockerEndpoint,
} from './selected-docker-endpoint.js';
import type { DockerDaemonPin } from './selected-docker-custody.js';
import {
  selectDockerCustody,
  selectedDockerNetnsChannel,
  selectedDockerWorkloadObservation,
} from './selected-docker-engine-read.js';
import {
  captureDockerCliEnginePlan,
  localDockerEngineDial,
  pinDockerCliApiVersion,
  pinnedDockerCliEngineDial,
  type DockerCliEnginePlan,
} from './selected-docker-engine-wire.js';
import { openDockerGuardian } from './selected-docker-guardian.js';
import type { LaunchedServer, ServerExit, ServerLaunchSpec } from './types.js';

/** The run's admitted Docker endpoint and lifetime, shared by its evals. */
export interface SelectedDockerLaunch {
  endpoint: SelectedDockerEndpoint;
  main: AbortSignal;
  runId: string;
  /** Capture the selected CLI when the caller has not run preflight. */
  localCli?: boolean;
  /** The exact connection admitted during image preflight. */
  cliPlan?: DockerCliEnginePlan;
  /** When preflight proved an image, its daemon must also own this launch. */
  pin?: DockerDaemonPin;
}

/** Select a daemon for an explicit lower-level launch and own its lifetime independently. */
export async function launchDirectDocker(
  spec: ServerLaunchSpec,
  image: string,
  retainOnFailure: boolean,
  runId: string = randomUUID()
): Promise<LaunchedServer> {
  const main = new AbortController();
  const scope = spec.signal ?? new AbortController().signal;
  const owners = AbortSignal.any([main.signal, scope]);
  const pending = selectCurrentDockerEndpoint(owners).then((endpoint) =>
    launchSelectedDocker(
      { ...spec, signal: scope },
      { endpoint, main: main.signal, runId, localCli: true },
      image,
      retainOnFailure
    )
  );
  const disposeAfterAbort = async () => {
    try {
      const server = await pending.catch(() => undefined);
      await server?.kill();
    } finally {
      releaseInterrupt();
    }
  };
  const releaseInterrupt = onInterrupt(async () => {
    main.abort();
    await disposeAfterAbort();
  });
  const onScopeAbort = () => void disposeAfterAbort().catch(() => {});
  scope.addEventListener('abort', onScopeAbort, { once: true });
  try {
    const server = await pending;
    return {
      ...server,
      async kill(options) {
        try {
          await server.kill(options);
        } finally {
          scope.removeEventListener('abort', onScopeAbort);
          releaseInterrupt();
        }
      },
    };
  } catch (error) {
    scope.removeEventListener('abort', onScopeAbort);
    releaseInterrupt();
    throw error;
  }
}

/** Start the ordinary eval server and proxy through one selected daemon and exact custody scope. */
export async function launchSelectedDocker(
  spec: ServerLaunchSpec,
  selection: SelectedDockerLaunch,
  image: string,
  retainOnFailure: boolean
): Promise<LaunchedServer> {
  const { endpoint, main, runId } = selection;
  const scope = spec.signal;
  if (!scope || main === scope || !runId)
    throw new Error('Docker eval requires independent owners.');
  const owners = AbortSignal.any([main, scope]);
  owners.throwIfAborted();
  const capturedPlan =
    selection.cliPlan ??
    (selection.localCli ? await captureDockerCliEnginePlan(endpoint, owners) : undefined);
  const cliPlan = capturedPlan && (await pinDockerCliApiVersion(capturedPlan, owners));
  const openEngine = cliPlan ? pinnedDockerCliEngineDial(cliPlan) : localDockerEngineDial(endpoint);
  const { pin } = await selectDockerCustody(openEngine, owners);
  if (
    selection.pin &&
    (selection.pin.endpointIdentity !== pin.endpointIdentity ||
      selection.pin.daemonIdentity !== pin.daemonIdentity)
  )
    throw new Error('The selected Docker daemon changed after preflight.');
  const guardian = openDockerGuardian(main, scope);
  const monitor = new AbortController();
  let proxy: NetnsProxy | undefined;
  let disposal: Promise<void> | undefined;

  async function dispose(retain: boolean) {
    owners.removeEventListener('abort', ownerLost);
    monitor.abort();
    const [relay, container] = await Promise.allSettled([
      Promise.resolve().then(() => proxy?.close()),
      guardian.stopAndJoin(retain),
    ]);
    const failures: unknown[] = [];
    if (relay.status === 'rejected') failures.push(relay.reason);
    if (container.status === 'rejected') failures.push(container.reason);
    else if (container.value.kind === 'cleanup-uncertain')
      failures.push(new Error('Docker eval container cleanup could not be confirmed.'));
    if (failures.length) throw new AggregateError(failures, 'Docker eval cleanup failed.');
  }

  function kill(opts: { failed?: boolean } = {}) {
    return (disposal ??= dispose(retainOnFailure && opts.failed === true));
  }

  function ownerLost() {
    void kill().catch(() => {});
  }

  try {
    const { sandboxRoot, env } = dockerServerInputs(spec);
    const { result: launched, container: owned } = await guardian.start({
      kind: 'start',
      pin,
      runId,
      ...(cliPlan ? { cliPlan } : { localApiVersion: endpoint.apiVersion }),
      ...(cliPlan && !selection.pin ? { pullIfMissing: true } : {}),
      workload: {
        Image: image,
        Env: env,
        HostConfig: {
          NetworkMode: 'none',
          CapDrop: ['ALL'],
          SecurityOpt: ['no-new-privileges'],
          Memory: CONTAINER_LIMITS.memoryBytes,
          MemorySwap: CONTAINER_LIMITS.memoryBytes,
          NanoCpus: CONTAINER_LIMITS.nanoCpus,
          PidsLimit: CONTAINER_LIMITS.pidsLimit,
          Binds: [`${sandboxRoot}:${CONTAINER_SANDBOX_ROOT}`],
        },
      },
    });
    if (launched.kind !== 'running')
      throw new Error(`Docker eval could not start (${launched.reason}).`);
    if (owned?.id !== launched.containerId)
      throw new Error('Docker eval identity was not confirmed.');
    owners.throwIfAborted();
    proxy = await startNetnsProxy({
      host: spec.host,
      port: spec.port,
      containerId: owned.id,
      open: selectedDockerNetnsChannel(openEngine, pin, owned),
      maxConcurrent: relayCeilingFor(CONTAINER_LIMITS.pidsLimit),
    });
    owners.throwIfAborted();
    owners.addEventListener('abort', ownerLost, { once: true });
    const observation = selectedDockerWorkloadObservation(openEngine, pin, owned);
    const exited: Promise<ServerExit> = observation.wait(monitor.signal).then(
      async (code) => {
        try {
          const { stdout, stderr } = await observation.readOutput(monitor.signal);
          return { code, signal: null, stderr: `${stdout}\n${stderr}`.slice(-LOG_TAIL_BYTES) };
        } catch {
          return { code, signal: null, stderr: 'Docker eval output was not observed.' };
        }
      },
      () => ({ code: null, signal: null, stderr: 'Docker eval exit was not observed.' })
    );
    return {
      baseUrl: proxy.baseUrl,
      projectCwd: `${CONTAINER_SANDBOX_ROOT}/project`,
      containerId: owned.id,
      exited,
      kill,
    };
  } catch (error) {
    try {
      await kill();
    } catch (stopError) {
      throw new ServerBootCleanupError(error, stopError);
    }
    throw error;
  }
}
