import { fork } from 'node:child_process';
import { createRequire } from 'node:module';
import type {
  DockerContainerState,
  DockerCustodyCleanup,
  DockerCustodyLaunch,
  DockerDaemonPin,
} from './selected-docker-custody.js';
import type { LocalDockerWorkload } from './selected-docker-engine-read.js';
import type { DockerCliEnginePlan } from './selected-docker-engine-wire.js';

const CLEANUP_MS = 10_000;

/** Private messages passed over the eval parent's inherited guardian channel. */
export type GuardianRequest =
  | {
      kind: 'start';
      pin: DockerDaemonPin;
      runId: string;
      cliPlan?: DockerCliEnginePlan;
      localApiVersion?: string;
      pullIfMissing?: true;
      workload: LocalDockerWorkload;
    }
  | { kind: 'stop'; retain: boolean };

/** A known running object or the worker's bounded lifecycle result. */
export type GuardianReport =
  | {
      kind: 'launch';
      result: DockerCustodyLaunch;
      container?: Pick<DockerContainerState, 'id' | 'name' | 'labels'>;
    }
  | { kind: 'cleanup'; result: DockerCustodyCleanup };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Keep container custody alive after the eval parent exits. */
export function openDockerGuardian(main: AbortSignal, scope: AbortSignal) {
  main.throwIfAborted();
  scope.throwIfAborted();
  const source = import.meta.url.endsWith('.ts');
  const entry = new URL(
    `./selected-docker-guardian-worker.${source ? 'ts' : 'js'}`,
    import.meta.url
  );
  const child = fork(entry, [], {
    execArgv: source ? ['--import', createRequire(import.meta.url).resolve('tsx')] : [],
    detached: true,
    stdio: ['pipe', 'ignore', 'ignore', 'ipc'],
    env: {},
  });
  const launch = deferred<Extract<GuardianReport, { kind: 'launch' }>>();
  const cleanup = deferred<DockerCustodyCleanup>();
  let launched = false;
  let closing = false;
  let cleanupReceipt: DockerCustodyCleanup | undefined;
  let deadline: NodeJS.Timeout | undefined;

  // Scope ownership is separate from the IPC connection representing the run.
  const closeScope = () => child.stdin?.end();
  const closeMain = () => send({ kind: 'stop', retain: false });
  scope.addEventListener('abort', closeScope, { once: true });
  main.addEventListener('abort', closeMain, { once: true });
  child.stdin?.on('error', closeMain);

  function unavailable() {
    launch.resolve({
      kind: 'launch',
      result: { kind: 'not-started', reason: 'daemon-unavailable' },
    });
    cleanup.resolve(cleanupReceipt ?? { kind: 'cleanup-uncertain', reason: 'daemon-unavailable' });
  }

  function send(request: GuardianRequest) {
    if (!child.connected) return;
    child.send(request, (error) => {
      if (error) closeScope();
    });
  }

  child.on('message', (message: GuardianReport) => {
    if (message.kind === 'launch') launch.resolve(message);
    else if (message.kind === 'cleanup') cleanupReceipt = message.result;
  });
  child.once('error', unavailable);
  child.once('close', () => {
    clearTimeout(deadline);
    scope.removeEventListener('abort', closeScope);
    main.removeEventListener('abort', closeMain);
    unavailable();
  });

  return {
    start(request: Extract<GuardianRequest, { kind: 'start' }>) {
      if (!launched) {
        launched = true;
        send(request);
      }
      return launch.promise;
    },
    stopAndJoin(retain: boolean) {
      if (!closing) {
        closing = true;
        deadline = setTimeout(() => {
          cleanup.resolve({ kind: 'cleanup-uncertain', reason: 'deadline' });
        }, CLEANUP_MS);
        deadline.unref();
        send({ kind: 'stop', retain });
      }
      return cleanup.promise;
    },
  };
}
