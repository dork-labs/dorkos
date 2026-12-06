import { afterEach, expect, it, vi } from 'vitest';
import {
  SelectedDockerCustody,
  type DockerContainerState,
  type SelectedDockerCustodyOptions,
  type DockerDaemonPin,
  type DockerMutationResult,
  type DockerOwnedCreate,
  type SelectedDockerConnection,
} from '../selected-docker-custody.js';

type Workload = { image: string };
const workload = { image: 'offline-fixture' };
const containerId = 'a'.repeat(64);
const pin: DockerDaemonPin = {
  endpointIdentity: 'fixture-endpoint',
  daemonIdentity: 'fixture-daemon',
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function applied<T>(value: T): DockerMutationResult<T> {
  return { kind: 'applied', value };
}

function fixture(
  launchDeadline?: number,
  recoverMissingImage?: SelectedDockerCustodyOptions<Workload>['recoverMissingImage']
) {
  const main = new AbortController();
  const scope = new AbortController();
  let identity = pin;
  let state: DockerContainerState | null = null;
  const install = (request: DockerOwnedCreate<Workload>) => {
    state = { id: containerId, name: request.name, labels: request.labels, state: 'created' };
  };
  const transition = (next: DockerContainerState['state']) => {
    if (!state) throw new Error('Expected the owned fixture container');
    state = { ...state, state: next };
  };
  const create = vi.fn<SelectedDockerConnection<Workload>['create']>(async (request) => {
    install(request);
    return applied(containerId);
  });
  const inspect = vi.fn<SelectedDockerConnection<Workload>['inspect']>(async (target) => {
    if (!state || ('id' in target ? state.id !== target.id : state.name !== target.name))
      return null;
    return state;
  });
  const start = vi.fn<SelectedDockerConnection<Workload>['start']>(async () => {
    transition('running');
    return applied(undefined);
  });
  const stop = vi.fn<SelectedDockerConnection<Workload>['stop']>(async () => transition('stopped'));
  const remove = vi.fn<SelectedDockerConnection<Workload>['remove']>(async () => {
    state = null;
  });
  const open = vi.fn(async (): Promise<SelectedDockerConnection<Workload>> => ({
    ...identity,
    create,
    inspect,
    start,
    stop,
    remove,
    close: vi.fn(),
  }));
  const custody = new SelectedDockerCustody({
    main: main.signal,
    scope: scope.signal,
    runId: 'fixture-run',
    pin,
    transport: { open },
    launchDeadline,
    recoverMissingImage,
  });
  return {
    custody,
    main,
    scope,
    create,
    inspect,
    start,
    stop,
    remove,
    open,
    install,
    transition,
    changeDaemon: (next: DockerDaemonPin) => {
      identity = next;
    },
  };
}

afterEach(() => vi.useRealTimers());

it('uses one exact created object and joins its observed removal', async () => {
  const f = fixture();
  expect(f.open).not.toHaveBeenCalled();
  const first = f.custody.start(workload);
  expect(f.custody.start(workload)).toBe(first);
  expect(await first).toEqual({ kind: 'running', containerId });
  expect(f.create).toHaveBeenCalledTimes(1);
  expect(f.create).toHaveBeenCalledWith(
    {
      name: expect.stringMatching(/^dorkos-eval-/u),
      labels: {
        'dorkos-eval': '1',
        'dorkos-eval-run': 'fixture-run',
        'dorkos-eval-scope': expect.any(String),
      },
      workload,
    },
    expect.any(AbortSignal)
  );
  expect(f.inspect.mock.calls[0]?.[0]).toEqual({ id: containerId });
  expect(f.inspect.mock.invocationCallOrder[0]).toBeLessThan(f.start.mock.invocationCallOrder[0]!);
  expect(f.start).toHaveBeenCalledExactlyOnceWith(containerId, expect.any(AbortSignal));
  const closed = f.custody.stopAndJoin();
  expect(f.custody.stopAndJoin()).toBe(closed);
  expect(await closed).toEqual({ kind: 'removed', containerId });
  expect(f.stop).toHaveBeenCalledExactlyOnceWith(containerId, 5_000, expect.any(AbortSignal));
  expect(f.remove).toHaveBeenCalledExactlyOnceWith(containerId, expect.any(AbortSignal));
  const [beforeRemoval, receipt] = f.inspect.mock.invocationCallOrder.slice(-2);
  const [remove] = f.remove.mock.invocationCallOrder;
  expect(f.stop.mock.invocationCallOrder[0]).toBeLessThan(beforeRemoval!);
  expect(beforeRemoval).toBeLessThan(remove!);
  expect(remove).toBeLessThan(receipt!);
  expect(f.inspect.mock.calls.at(-2)?.[0]).toEqual({ id: containerId });
  expect(f.inspect.mock.calls.at(-1)?.[0]).toEqual({ id: containerId });
  expect(await f.custody.start(workload)).toEqual({ kind: 'not-started', reason: 'closed' });
});

it('joins a start requested synchronously during connection setup', async () => {
  const f = fixture();
  const open = f.open.getMockImplementation()!;
  let nested: ReturnType<typeof f.custody.start> | undefined;
  f.open.mockImplementationOnce(() => {
    nested = f.custody.start(workload);
    return open();
  });
  const first = f.custody.start(workload);
  try {
    const result = await first;
    await nested;
    expect(nested).toBe(first);
    expect(result).toEqual({ kind: 'running', containerId });
    expect(f.create).toHaveBeenCalledTimes(1);
    expect(f.start).toHaveBeenCalledTimes(1);
  } finally {
    await f.custody.stopAndJoin();
  }
});

it.each(['main', 'scope'] as const)('leaves the daemon unopened after %s closes', async (owner) => {
  const f = fixture();
  f[owner].abort();
  expect(await f.custody.start(workload)).toEqual({ kind: 'not-started', reason: 'closed' });
  expect(await f.custody.stopAndJoin()).toEqual({ kind: 'never-acquired' });
  expect(f.open).not.toHaveBeenCalled();
});

it('joins on independent scope loss after the container is running', async () => {
  const f = fixture();
  expect(await f.custody.start(workload)).toEqual({ kind: 'running', containerId });
  f.scope.abort();
  await vi.waitFor(() => expect(f.remove).toHaveBeenCalledTimes(1));
  expect(await f.custody.stopAndJoin()).toEqual({ kind: 'removed', containerId });
});

it('leaves time for exact removal when the graceful stop reply does not arrive', async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.stop.mockImplementationOnce(() => new Promise<void>(() => {}));
  expect(await f.custody.start(workload)).toEqual({ kind: 'running', containerId });
  const done = f.custody.stopAndJoin();
  await vi.advanceTimersByTimeAsync(4_999);
  expect(f.remove).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(await done).toEqual({ kind: 'removed', containerId });
  expect(f.stop).toHaveBeenCalledTimes(1);
  expect(f.remove).toHaveBeenCalledExactlyOnceWith(containerId, expect.any(AbortSignal));
});

it.each([
  { ...pin, endpointIdentity: 'different-endpoint' },
  { ...pin, daemonIdentity: 'different-daemon' },
])('cannot act through a different selected channel', async (different) => {
  const f = fixture();
  expect(await f.custody.start(workload)).toEqual({ kind: 'running', containerId });
  f.changeDaemon(different);
  expect(await f.custody.stopAndJoin()).toEqual({
    kind: 'cleanup-uncertain',
    reason: 'daemon-changed',
  });
  expect(f.remove).not.toHaveBeenCalled();
  expect(f.stop).not.toHaveBeenCalled();
});

it('requires an exact owned object before starting or cleaning it', async () => {
  const f = fixture();
  f.inspect.mockImplementation(async () => ({
    id: containerId,
    name: f.create.mock.calls[0]![0].name,
    labels: { ...f.create.mock.calls[0]![0].labels, 'dorkos-eval-scope': 'different-scope' },
    state: 'created',
  }));
  expect(await f.custody.start(workload)).toEqual({
    kind: 'not-started',
    reason: 'container-mismatch',
  });
  expect(await f.custody.stopAndJoin()).toEqual({
    kind: 'cleanup-uncertain',
    reason: 'container-mismatch',
  });
  expect(f.start).not.toHaveBeenCalled();
  expect(f.remove).not.toHaveBeenCalled();
});

it.each([false, true])('reconciles a late create with image recovery %s', async (recoverImage) => {
  vi.useFakeTimers();
  const recover = vi.fn(async () => {});
  const f = fixture(undefined, recoverImage ? recover : undefined);
  if (recoverImage)
    f.create.mockResolvedValueOnce({ kind: 'not-applied', reason: 'image-missing' });
  const entered = deferred<DockerOwnedCreate<Workload>>();
  const complete = deferred<DockerMutationResult<string>>();
  f.create.mockImplementationOnce((request) => {
    entered.resolve(request);
    return complete.promise;
  });
  const launching = f.custody.start(workload);
  const request = await entered.promise;
  f.main.abort();
  expect(await launching).toEqual({ kind: 'not-started', reason: 'closed' });
  expect(f.inspect.mock.calls[0]?.[0]).toEqual({ name: request.name });
  const shorterJoin = f.custody.stopAndJoin({ deadline: performance.now() + 10 });
  await vi.advanceTimersByTimeAsync(10);
  expect(await shorterJoin).toEqual({ kind: 'cleanup-uncertain', reason: 'deadline' });
  f.install(request);
  complete.resolve(applied(containerId));
  await vi.advanceTimersByTimeAsync(25);
  expect(await f.custody.stopAndJoin()).toEqual({ kind: 'removed', containerId });
  expect(recover).toHaveBeenCalledTimes(recoverImage ? 1 : 0);
  expect(f.start).not.toHaveBeenCalled();
  expect(f.remove).toHaveBeenCalledExactlyOnceWith(containerId, expect.any(AbortSignal));
});

it('waits for an outstanding start before accepting a stopped observation', async () => {
  vi.useFakeTimers();
  const f = fixture();
  const entered = deferred<void>();
  const complete = deferred<DockerMutationResult<undefined>>();
  f.start.mockImplementationOnce(() => {
    entered.resolve();
    return complete.promise;
  });
  const launching = f.custody.start(workload);
  await entered.promise;
  const closed = f.custody.stopAndJoin({ retain: true });
  expect(await launching).toEqual({ kind: 'not-started', reason: 'closed' });
  await vi.advanceTimersByTimeAsync(50);
  expect(f.stop).not.toHaveBeenCalled();
  expect(f.remove).not.toHaveBeenCalled();
  f.transition('running');
  complete.resolve(applied(undefined));
  await vi.advanceTimersByTimeAsync(25);
  expect(await closed).toEqual({ kind: 'retained-stopped', containerId });
  expect(f.start).toHaveBeenCalledTimes(1);
  expect(f.stop).toHaveBeenCalledExactlyOnceWith(containerId, 5_000, expect.any(AbortSignal));
});

it('observes an ambiguous create in its exact scope without repeating it', async () => {
  const recoverImage = vi.fn(async () => {});
  const f = fixture(undefined, recoverImage);
  f.create.mockImplementationOnce(async (request) => {
    f.install(request);
    return { kind: 'unknown' };
  });
  expect(await f.custody.start(workload)).toEqual({
    kind: 'not-started',
    reason: 'create-unconfirmed',
  });
  expect(await f.custody.stopAndJoin()).toEqual({ kind: 'removed', containerId });
  expect(f.create).toHaveBeenCalledTimes(1);
  expect(recoverImage).not.toHaveBeenCalled();
  expect(f.start).not.toHaveBeenCalled();
  expect(f.inspect.mock.calls[0]?.[0]).toEqual({ name: f.create.mock.calls[0]![0].name });
});

it('uses a checked connection to recover one definitive image miss before retrying create', async () => {
  const recover = vi.fn<NonNullable<SelectedDockerCustodyOptions<Workload>['recoverMissingImage']>>(
    async () => {}
  );
  const f = fixture(undefined, recover);
  f.create.mockResolvedValueOnce({ kind: 'not-applied', reason: 'image-missing' });
  expect(await f.custody.start(workload)).toEqual({ kind: 'running', containerId });
  expect(recover).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining(pin),
    workload,
    expect.any(AbortSignal)
  );
  expect(f.create).toHaveBeenCalledTimes(2);
  expect(f.create.mock.calls[1]?.[0]).toBe(f.create.mock.calls[0]?.[0]);
  expect(recover.mock.invocationCallOrder[0]).toBeLessThan(f.create.mock.invocationCallOrder[1]!);
  expect(f.start).toHaveBeenCalledTimes(1);
  expect(await f.custody.stopAndJoin()).toEqual({ kind: 'removed', containerId });
});

it('does not retry create when the scope closes during image recovery', async () => {
  const recovering = deferred<void>();
  const complete = deferred<void>();
  const f = fixture(undefined, async () => {
    recovering.resolve();
    await complete.promise;
  });
  f.create.mockResolvedValueOnce({ kind: 'not-applied', reason: 'image-missing' });
  const launching = f.custody.start(workload);
  await recovering.promise;
  f.scope.abort();
  expect(await launching).toEqual({ kind: 'not-started', reason: 'closed' });
  expect(await f.custody.stopAndJoin()).toEqual({ kind: 'never-acquired' });
  complete.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(f.create).toHaveBeenCalledTimes(1);
  expect(f.start).not.toHaveBeenCalled();
});

it('reports a confirmed missing image without starting or cleaning up a container', async () => {
  const f = fixture();
  f.create.mockResolvedValueOnce({ kind: 'not-applied', reason: 'image-missing' });
  expect(await f.custody.start(workload)).toEqual({ kind: 'not-started', reason: 'image-missing' });
  expect(await f.custody.stopAndJoin()).toEqual({ kind: 'never-acquired' });
  expect(f.create).toHaveBeenCalledTimes(1);
  expect(f.start).not.toHaveBeenCalled();
  expect(f.inspect).not.toHaveBeenCalled();
  expect(f.remove).not.toHaveBeenCalled();
});

it('still has an uncertain join at the cleanup deadline when create may finish later', async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.create.mockResolvedValueOnce({ kind: 'unknown' });
  await f.custody.start(workload);
  const closed = f.custody.stopAndJoin();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await closed).toEqual({ kind: 'cleanup-uncertain', reason: 'deadline' });
  expect(f.create).toHaveBeenCalledTimes(1);
  expect(f.start).not.toHaveBeenCalled();
  expect(f.remove).not.toHaveBeenCalled();
});

it('keeps cleanup uncertain when start may still take effect on the verified object', async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.start.mockResolvedValueOnce({ kind: 'unknown' });
  expect(await f.custody.start(workload)).toEqual({
    kind: 'not-started',
    reason: 'start-unconfirmed',
  });
  const closed = f.custody.stopAndJoin();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await closed).toEqual({ kind: 'cleanup-uncertain', reason: 'deadline' });
  expect(f.start).toHaveBeenCalledTimes(1);
  expect(f.stop).not.toHaveBeenCalled();
  expect(f.remove).not.toHaveBeenCalled();
});

it('lets an enclosing launch deadline end useful work while cleanup waits for the result', async () => {
  vi.useFakeTimers();
  const f = fixture(performance.now() + 100);
  const entered = deferred<DockerOwnedCreate<Workload>>();
  const complete = deferred<DockerMutationResult<string>>();
  f.create.mockImplementationOnce((request) => {
    entered.resolve(request);
    return complete.promise;
  });
  const launching = f.custody.start(workload);
  const request = await entered.promise;
  await vi.advanceTimersByTimeAsync(100);
  expect(await launching).toEqual({ kind: 'not-started', reason: 'deadline' });
  f.install(request);
  complete.resolve(applied(containerId));
  await vi.advanceTimersByTimeAsync(25);
  expect(await f.custody.stopAndJoin()).toEqual({ kind: 'removed', containerId });
  expect(f.start).not.toHaveBeenCalled();
});

it('does not report a retained object as stopped without a confirmed observation', async () => {
  const f = fixture();
  expect(await f.custody.start(workload)).toEqual({ kind: 'running', containerId });
  f.stop.mockImplementationOnce(async () => f.transition('restarting'));
  expect(await f.custody.stopAndJoin({ retain: true })).toEqual({
    kind: 'cleanup-uncertain',
    reason: 'cleanup-unconfirmed',
  });
  expect(f.stop).toHaveBeenCalledTimes(1);
  expect(f.remove).not.toHaveBeenCalled();
});
