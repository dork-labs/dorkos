import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackendObservation } from '../../../apps/server/src/services/computers/backend/types.js';
import { observeStockUpgrade, returnQualificationGuest } from '../qualification-lifecycle.js';
import {
  createReadinessCapture,
  guestControlFailure,
  guestReadinessCommand,
  hostReadiness,
  readGuestReadiness,
} from '../runtime-readiness.js';

const forwarding = 'http://127.0.0.1:49123/session';
const authorization = 'Basic Zml4dHVyZTpvbmU=';
const hostObservation = { hostHttpStatus: 200, hostHttpOutcome: 'status' } as const;
const guestUnit = {
  activeState: 'active',
  subState: 'running',
  freezerState: 'running',
  restarts: 1,
  invocationStable: true,
} as const;
const guestObservation = {
  guestControlOutcome: 'completed',
  guestHttpStatus: 401,
  guestHttpOutcome: 'status',
  guestUnit,
  dependencyWarningObserved: true,
} as const;
const unknownGuest = {
  guestControlOutcome: 'not-run',
  guestHttpStatus: null,
  guestHttpOutcome: 'not-run',
  guestUnit: null,
  dependencyWarningObserved: null,
} as const;

describe('owned qualification return', () => {
  const identity = { id: 'fixture-owner', instanceName: 'computer' };
  it('stops the running fixture hidden behind pending readiness', async () => {
    const status = vi.fn<() => Promise<BackendObservation>>().mockResolvedValue({
      phase: 'uncertain',
      generation: 3,
    });
    const stop = vi.fn<() => Promise<BackendObservation>>().mockResolvedValue({
      phase: 'stopped',
      generation: 4,
    });
    await expect(returnQualificationGuest({ status, stop }, identity, 3)).resolves.toEqual({
      phase: 'stopped',
      generation: 4,
    });
    expect(stop).toHaveBeenCalledExactlyOnceWith(identity, 4);
    stop.mockResolvedValue({ phase: 'stopped', generation: 3 });
    await expect(returnQualificationGuest({ status, stop }, identity, 3)).resolves.toMatchObject({
      phase: 'uncertain',
    });
    stop.mockClear();
    status.mockResolvedValue({ phase: 'uncertain', generation: 0 });
    await expect(returnQualificationGuest({ status, stop }, identity, 3)).resolves.toMatchObject({
      phase: 'uncertain',
    });
    status.mockResolvedValue({ phase: 'running', generation: 4 });
    await expect(returnQualificationGuest({ status, stop }, identity, 3)).resolves.toMatchObject({
      phase: 'uncertain',
    });
    expect(stop).not.toHaveBeenCalled();
  });

  it('requires the original marker and positive stock upgrade observation', async () => {
    const exec = vi.fn<Parameters<typeof observeStockUpgrade>[0]['exec']>();
    exec.mockResolvedValueOnce({ exitCode: 0, stdout: 'legacy\n', stderr: '' });
    const marker = await observeStockUpgrade({ exec }, identity, 'legacy');
    exec.mockResolvedValueOnce({ exitCode: 0, stdout: 'upgraded\n', stderr: '' });
    await expect(observeStockUpgrade({ exec }, identity, 'upgraded', marker)).resolves.toBe(marker);
    expect(exec.mock.calls.map(([owner, command]) => [owner, command.argv.slice(-3)])).toEqual([
      [identity, ['legacy', marker, '1.19.0']],
      [identity, ['upgraded', marker, '1.19.0']],
    ]);
    exec.mockResolvedValue({ exitCode: 0, stdout: 'preserved\n', stderr: '' });
    await expect(observeStockUpgrade({ exec }, identity, 'upgraded', marker)).rejects.toThrow(
      'QUALIFICATION_STOCK_UPGRADED_DISK_UNPROVEN'
    );
  });
});

function seedCreate(signal?: AbortSignal, auth = authorization) {
  return new Request(forwarding, {
    method: 'POST',
    headers: { Authorization: auth },
    signal: signal ?? null,
  });
}

function startPending(capture: ReturnType<typeof createReadinessCapture>) {
  void capture.fetchCreate(seedCreate(), () => new Promise<Response>(() => {}));
}

describe('overlapping qualification creates', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });

  afterEach(() => vi.useRealTimers());

  it('uses the earlier existing deadline and records a single status-only snapshot', async () => {
    const host = vi.fn(async () => hostObservation);
    const guest = vi.fn(async () => guestObservation);
    const record = vi.fn(async () => {});
    const capture = createReadinessCapture({ host, guest, record });
    capture.within(30_000);
    startPending(capture);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(guest).not.toHaveBeenCalled();
    capture.within(29_000);
    startPending(capture);

    await vi.advanceTimersByTimeAsync(13_999);
    expect(record).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(guest).toHaveBeenCalledExactlyOnceWith(3_000);
    expect(host).toHaveBeenCalledExactlyOnceWith(
      new URL(forwarding).origin,
      authorization,
      expect.any(AbortSignal)
    );
    expect(record).toHaveBeenCalledExactlyOnceWith({ ...hostObservation, ...guestObservation });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(host).toHaveBeenCalledTimes(1);
    expect(capture.stop()).toMatchObject({ disposition: 'saved', createsPending: 2 });
  });

  it('cancels an in-flight observation when either create settles', async () => {
    const host = vi.fn(
      async (_origin: string, _authorization: string, _signal: AbortSignal) => hostObservation
    );
    const guest = vi.fn(() => new Promise<typeof guestObservation>(() => {}));
    const record = vi.fn(async () => {});
    const capture = createReadinessCapture({ host, guest, record });
    capture.within(30_000);
    const abort = new AbortController();
    const fetcher = (request: Request) =>
      new Promise<Response>((_resolve, reject) =>
        request.signal.addEventListener('abort', () => reject(request.signal.reason), {
          once: true,
        })
      );
    const first = capture.fetchCreate(seedCreate(abort.signal), fetcher);
    const firstRejected = expect(first).rejects.toMatchObject({ name: 'AbortError' });
    startPending(capture);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(guest).toHaveBeenCalledTimes(1);
    abort.abort();
    await firstRejected;
    const [, , signal] = host.mock.calls[0]!;
    expect(signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(record).not.toHaveBeenCalled();
    expect(capture.stop()).toEqual({
      disposition: 'overlap-ended',
      createsStarted: 2,
      createsPending: 1,
      createsRejected: 0,
      createsAborted: 1,
      createHttpStatuses: [],
      ...hostObservation,
      ...unknownGuest,
      guestControlOutcome: 'pending',
    });
  });

  it('keeps a host status when the guest misses the diagnostic budget', async () => {
    const guest = vi.fn(() => new Promise<typeof guestObservation>(() => {}));
    const record = vi.fn(async () => {});
    const capture = createReadinessCapture({ host: async () => hostObservation, guest, record });
    capture.within(30_000);
    startPending(capture);
    startPending(capture);
    await vi.advanceTimersByTimeAsync(27_999);
    expect(record).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(record).toHaveBeenCalledExactlyOnceWith({
      ...hostObservation,
      ...unknownGuest,
      guestControlOutcome: 'timeout',
    });
  });

  it('keeps the guest unit state when its HTTP request and the host probe both time out', async () => {
    const guest = {
      ...guestObservation,
      guestHttpStatus: null,
      guestHttpOutcome: 'timeout',
      dependencyWarningObserved: null,
    } as const;
    const record = vi.fn(async () => {});
    const capture = createReadinessCapture({
      host: () => new Promise(() => {}),
      guest: async () => guest,
      record,
    });
    capture.within(30_000);
    startPending(capture);
    startPending(capture);
    await vi.advanceTimersByTimeAsync(28_000);
    expect(record).toHaveBeenCalledExactlyOnceWith({
      hostHttpStatus: null,
      hostHttpOutcome: 'timeout',
      ...guest,
    });
    capture.stop();
  });

  it('keeps the host result when guest administration fails before making an HTTP observation', async () => {
    const record = vi.fn(async () => {});
    const capture = createReadinessCapture({
      host: async () => hostObservation,
      guest: async () => guestControlFailure('failed'),
      record,
    });
    capture.within(30_000);
    startPending(capture);
    startPending(capture);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(record).toHaveBeenCalledExactlyOnceWith({
      ...hostObservation,
      ...unknownGuest,
      guestControlOutcome: 'failed',
    });
    capture.stop();
  });

  it('leaves both creates alone when they carry different authorization', async () => {
    const host = vi.fn(async () => hostObservation);
    const guest = vi.fn(async () => guestObservation);
    const capture = createReadinessCapture({ host, guest, record: vi.fn() });
    const fetcher = vi.fn(() => new Promise<Response>(() => {}));
    capture.within(30_000);
    void capture.fetchCreate(seedCreate(), fetcher);
    void capture.fetchCreate(seedCreate(undefined, 'Basic Zml4dHVyZTp0d28='), fetcher);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(host).not.toHaveBeenCalled();
    expect(guest).not.toHaveBeenCalled();
    expect(capture.stop()).toMatchObject({ disposition: 'authorization-mismatch' });
  });

  it('does not sample a fast pair or start a probe after expiry', async () => {
    const host = vi.fn(async () => hostObservation);
    const guest = vi.fn(async () => guestObservation);
    const record = vi.fn(async () => {});
    const fast = createReadinessCapture({ host, guest, record });
    fast.within(30_000);
    const fastResponse = fast.fetchCreate(
      seedCreate(),
      async () => new Response(null, { status: 201 })
    );
    startPending(fast);
    expect((await fastResponse).status).toBe(201);
    await vi.advanceTimersByTimeAsync(30_000);
    const expired = createReadinessCapture({ host, guest, record });
    expired.within(29_900);
    startPending(expired);
    startPending(expired);
    await vi.runAllTimersAsync();
    expect(host).not.toHaveBeenCalled();
    expect(guest).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(fast.stop()).toMatchObject({ disposition: 'overlap-ended', createHttpStatuses: [201] });
    expect(expired.stop()).toMatchObject({ disposition: 'expired', createsPending: 2 });
  });

  it('clips a late pair to the remaining time and discards samples at expiry', async () => {
    const guest = vi.fn(() => new Promise<typeof guestObservation>(() => {}));
    const record = vi.fn(async () => {});
    const capture = createReadinessCapture({ host: async () => hostObservation, guest, record });
    capture.within(30_000);
    startPending(capture);
    await vi.advanceTimersByTimeAsync(29_000);
    startPending(capture);
    await vi.advanceTimersByTimeAsync(1);
    expect(guest).toHaveBeenCalledExactlyOnceWith(1_000);
    await vi.advanceTimersByTimeAsync(999);
    expect(record).not.toHaveBeenCalled();
  });

  it('counts both guarded create rejections without recording transport errors', async () => {
    const guest = vi.fn(async () => guestObservation);
    const record = vi.fn(async () => {});
    const capture = createReadinessCapture({ guest, record });
    const error = new Error('fixture transport error');
    const calls: [string, string][] = [];
    const fetcher = async (request: Request) => {
      calls.push([request.method, new URL(request.url).pathname]);
      throw error;
    };
    capture.within(30_000);
    const outcomes = await Promise.allSettled([
      capture.fetchCreate(seedCreate(), fetcher),
      capture.fetchCreate(seedCreate(), fetcher),
    ]);
    expect(outcomes).toEqual([
      { status: 'rejected', reason: error },
      { status: 'rejected', reason: error },
    ]);
    expect(calls).toEqual([
      ['POST', '/session'],
      ['POST', '/session'],
    ]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(guest).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(capture.stop()).toEqual({
      disposition: 'overlap-ended',
      createsStarted: 2,
      createsPending: 0,
      createsRejected: 2,
      createsAborted: 0,
      createHttpStatuses: [],
      hostHttpStatus: null,
      hostHttpOutcome: 'not-run',
      ...unknownGuest,
    });
  });

  it('keeps pending transport and probe outcomes when the private receipt write fails', async () => {
    const record = vi.fn(async () => {
      throw new Error('fixture write error');
    });
    const capture = createReadinessCapture({
      host: async () => hostObservation,
      guest: async () => guestObservation,
      record,
    });
    capture.within(30_000);
    startPending(capture);
    startPending(capture);
    await vi.advanceTimersByTimeAsync(25_000);
    const snapshot = { ...hostObservation, ...guestObservation };
    expect(record).toHaveBeenCalledExactlyOnceWith(snapshot);
    expect(capture.stop()).toEqual({
      ...snapshot,
      disposition: 'write-failed',
      createsStarted: 2,
      createsPending: 2,
      createsRejected: 0,
      createsAborted: 0,
      createHttpStatuses: [],
    });
  });
});

it('uses the same authorization on a fresh exact loopback health probe and discards its body', async () => {
  const destroy = vi.fn();
  const open = vi.fn<NonNullable<Parameters<typeof hostReadiness>[3]>>(
    (_url, _options, received) => {
      queueMicrotask(() => received({ statusCode: 200, destroy }));
      return new EventEmitter();
    }
  );
  const signal = new AbortController().signal;
  const origin = new URL(forwarding).origin;
  await expect(hostReadiness(forwarding, authorization, signal, open)).resolves.toEqual(
    hostObservation
  );
  await expect(
    hostReadiness('http://fixture@127.0.0.1:49123', authorization, signal, open)
  ).resolves.toEqual({
    hostHttpStatus: null,
    hostHttpOutcome: 'not-run',
  });
  await expect(hostReadiness(forwarding, 'not-basic', signal, open)).resolves.toEqual({
    hostHttpStatus: null,
    hostHttpOutcome: 'not-run',
  });
  expect(open).toHaveBeenCalledExactlyOnceWith(
    new URL('/global/health', origin),
    { signal, agent: false, headers: { Authorization: authorization } },
    expect.any(Function)
  );
  expect(destroy).toHaveBeenCalledOnce();
  expect(guestReadinessCommand(3_000).join(' ')).not.toContain(authorization);
});

it('reports a host transport failure without returning the exception', async () => {
  const open = vi.fn<NonNullable<Parameters<typeof hostReadiness>[3]>>(() => {
    const request = new EventEmitter();
    queueMicrotask(() => request.emit('error', new Error('fixture transport detail')));
    return request;
  });
  const signal = new AbortController().signal;
  await expect(hostReadiness(forwarding, authorization, signal, open)).resolves.toEqual({
    hostHttpStatus: null,
    hostHttpOutcome: 'failed',
  });
});

it('projects the fixed guest unit fields independently of HTTP', () => {
  const unit = ['active', 'running', 'running', 1, true];
  expect(readGuestReadiness(JSON.stringify([401, 'status', unit, true]))).toEqual(guestObservation);
  expect(readGuestReadiness(JSON.stringify([null, 'timeout', unit, null]))).toEqual({
    ...guestObservation,
    guestHttpStatus: null,
    guestHttpOutcome: 'timeout',
    dependencyWarningObserved: null,
  });
  expect(readGuestReadiness('[401,"status",null,"fixture log text"]')).toEqual({
    ...guestObservation,
    guestUnit: null,
    dependencyWarningObserved: null,
  });
  expect(
    readGuestReadiness('[401,"status",["fixture output","running","frozen",2,false],null]')
  ).toEqual({
    ...guestObservation,
    guestUnit: {
      activeState: null,
      subState: 'running',
      freezerState: 'frozen',
      restarts: 2,
      invocationStable: false,
    },
    dependencyWarningObserved: null,
  });
  expect(readGuestReadiness('[401,"timeout",null,null]')).toEqual({
    ...unknownGuest,
    guestControlOutcome: 'invalid',
  });
});
