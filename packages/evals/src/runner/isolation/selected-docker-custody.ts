import { randomUUID } from 'node:crypto';

const CLEANUP_MS = 10_000;
const STOP_GRACE_MS = 5_000;
const RECONCILE_INTERVAL_MS = 25;
const FULL_ID = /^[a-f0-9]{64}$/u;

/** Transport-proven identities for the authenticated endpoint and its daemon. */
export interface DockerDaemonPin {
  readonly endpointIdentity: string;
  readonly daemonIdentity: string;
}

/** The scope names only its own fresh container, then only its full ID. */
export type DockerContainerTarget = { name: string } | { id: string };

/** Normalized daemon state for a single exact lookup. */
export interface DockerContainerState {
  readonly id: string;
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly state: 'created' | 'running' | 'stopped' | 'restarting' | 'transitioning';
}

/** Refusal is definitive. An unknown reply may still become a daemon mutation. */
export type DockerMutationResult<T> =
  | { kind: 'applied'; value: T }
  | { kind: 'not-applied'; reason?: 'image-missing' }
  | { kind: 'unknown' };

/** Ownership keys travel separately from the caller's admitted isolation configuration. */
export interface DockerOwnedCreate<Workload> {
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly workload: Workload;
}

/** One authenticated daemon channel. Only an authoritative absence returns null. */
export interface SelectedDockerConnection<Workload> extends DockerDaemonPin {
  create(
    request: DockerOwnedCreate<Workload>,
    signal: AbortSignal
  ): Promise<DockerMutationResult<string>>;
  inspect(target: DockerContainerTarget, signal: AbortSignal): Promise<DockerContainerState | null>;
  start(id: string, signal: AbortSignal): Promise<DockerMutationResult<undefined>>;
  stop(id: string, graceMs: number, signal: AbortSignal): Promise<void>;
  /** Remove the verified exact object, including when it is running. */
  remove(id: string, signal: AbortSignal): Promise<void>;
  /** Release the connection without waiting on daemon work. Must not throw. */
  close(): void;
}

/** Opens only the selected authenticated endpoint, reporting proven identities on each open. */
export interface SelectedDockerTransport<Workload> {
  open(signal: AbortSignal): Promise<SelectedDockerConnection<Workload>>;
}

/** Inputs supplied by the authorized caller after its existing image and launch admission. */
export interface SelectedDockerCustodyOptions<Workload> {
  readonly runId: string;
  readonly pin: DockerDaemonPin;
  readonly transport: SelectedDockerTransport<Workload>;
  readonly main: AbortSignal;
  readonly scope: AbortSignal;
  /** Existing enclosing acquisition deadline, in the performance.now() clock. */
  readonly launchDeadline?: number;
  /** Direct launch may acquire its image on the checked connection after a definitive miss. */
  readonly recoverMissingImage?: (
    connection: SelectedDockerConnection<Workload>,
    workload: Workload,
    signal: AbortSignal
  ) => Promise<void>;
}

type Fault =
  | 'closed'
  | 'deadline'
  | 'daemon-changed'
  | 'daemon-unavailable'
  | 'container-mismatch'
  | 'image-missing'
  | 'create-unconfirmed'
  | 'start-unconfirmed'
  | 'cleanup-unconfirmed';

/** Acquisition publishes only after exact running state has been observed. */
export type DockerCustodyLaunch =
  { kind: 'running'; containerId: string } | { kind: 'not-started'; reason: Fault };

/** A clean join carries the exact outcome, independently of the launch result. */
export type DockerCustodyCleanup =
  | { kind: 'never-acquired' }
  | { kind: 'removed' | 'retained-stopped'; containerId: string }
  | { kind: 'cleanup-uncertain'; reason: Fault };

/** An optional retained artifact stays stopped. The caller's deadline may clip its join. */
export interface DockerCustodyCloseOptions {
  readonly retain?: boolean;
  readonly deadline?: number;
}

class CustodyFault extends Error {
  constructor(readonly reason: Fault) {
    super(reason);
  }
}

function faultOf(error: unknown): Fault {
  return error instanceof CustodyFault ? error.reason : 'daemon-unavailable';
}

class OperationWindow {
  private readonly elapsed = new AbortController();
  private readonly timer: ReturnType<typeof setTimeout> | undefined;
  readonly signal: AbortSignal;

  constructor(
    private readonly deadline?: number,
    owner?: AbortSignal
  ) {
    this.signal = owner ? AbortSignal.any([owner, this.elapsed.signal]) : this.elapsed.signal;
    if (deadline !== undefined && Number.isFinite(deadline))
      this.timer = setTimeout(
        () => this.elapsed.abort(),
        Math.max(0, deadline - performance.now())
      );
  }

  check(): void {
    if (this.deadline !== undefined && performance.now() >= this.deadline) this.elapsed.abort();
    if (this.signal.aborted)
      throw new CustodyFault(this.elapsed.signal.aborted ? 'deadline' : 'closed');
  }

  async wait<T>(work: Promise<T>): Promise<T> {
    let abort!: () => void;
    const canceled = new Promise<never>((_resolve, reject) => {
      abort = () => reject(new CustodyFault(this.elapsed.signal.aborted ? 'deadline' : 'closed'));
      this.signal.addEventListener('abort', abort, { once: true });
      if (this.signal.aborted) abort();
    });
    try {
      const value = await Promise.race([work, canceled]);
      this.check();
      return value;
    } finally {
      this.signal.removeEventListener('abort', abort);
    }
  }

  finish(): void {
    clearTimeout(this.timer);
  }

  async waitForObservation(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await this.wait(
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, RECONCILE_INTERVAL_MS);
        })
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

interface ObservedMutation<T> {
  issued: boolean;
  result?: DockerMutationResult<T>;
}

function isStopped(state: DockerContainerState): boolean {
  return state.state === 'created' || state.state === 'stopped';
}

/** One eval scope's exact daemon-owned lifecycle, with no default transport or I/O on construction. */
export class SelectedDockerCustody<Workload> {
  private readonly name = `dorkos-eval-${randomUUID()}`;
  private readonly labels: Readonly<Record<string, string>>;
  private readonly pin: DockerDaemonPin;
  private readonly owners: AbortSignal;
  private readonly closing = new AbortController();
  private readonly acquisitionOwner: AbortSignal;
  private create: ObservedMutation<string> = { issued: false };
  private readonly startMutation: ObservedMutation<undefined> = { issued: false };
  private readonly ownerLost = () => void this.stopAndJoin();
  private launch?: Promise<DockerCustodyLaunch>;
  private cleanup?: Promise<DockerCustodyCleanup>;
  private cleanupDeadline = Infinity;
  private verifiedId?: string;

  constructor(private readonly options: SelectedDockerCustodyOptions<Workload>) {
    if (options.main === options.scope || !options.runId)
      throw new Error('Container custody requires an identified run and independent owners');
    this.labels = Object.freeze({
      'dorkos-eval': '1',
      'dorkos-eval-run': options.runId,
      'dorkos-eval-scope': randomUUID(),
    });
    this.pin = { ...options.pin };
    this.owners = AbortSignal.any([options.main, options.scope]);
    this.acquisitionOwner = AbortSignal.any([this.owners, this.closing.signal]);
  }

  /** Share one launch. Only a definite image miss and completed recovery allow a second create. */
  start(workload: Workload): Promise<DockerCustodyLaunch> {
    if (this.acquisitionOwner.aborted)
      return Promise.resolve({ kind: 'not-started', reason: 'closed' });
    if (!this.launch) {
      this.owners.addEventListener('abort', this.ownerLost, { once: true });
      this.launch = Promise.resolve().then(() => this.acquire(workload));
    }
    return this.launch;
  }

  /** Return the pinned identity of this exact acquired container for later observations. */
  ownedContainer(id: string): Pick<DockerContainerState, 'id' | 'name' | 'labels'> {
    if (id !== this.verifiedId) throw new CustodyFault('container-mismatch');
    return { id, name: this.name, labels: this.labels };
  }

  /** Latch closure once. A shorter later wait leaves already armed cleanup running. */
  stopAndJoin(options: DockerCustodyCloseOptions = {}): Promise<DockerCustodyCleanup> {
    if (!this.cleanup) {
      this.cleanupDeadline = Math.min(performance.now() + CLEANUP_MS, options.deadline ?? Infinity);
      this.cleanup = Promise.resolve().then(() => this.reconcile(options.retain === true));
      this.owners.removeEventListener('abort', this.ownerLost);
      this.closing.abort();
    }
    return options.deadline !== undefined && options.deadline < this.cleanupDeadline
      ? this.observeCleanup(this.cleanup, options.deadline)
      : this.cleanup;
  }

  private async acquire(workload: Workload): Promise<DockerCustodyLaunch> {
    const window = new OperationWindow(this.options.launchDeadline, this.acquisitionOwner);
    try {
      const create = await this.createWithAdmission(window, workload);
      if (create.kind === 'not-applied' && create.reason === 'image-missing')
        throw new CustodyFault('image-missing');
      if (create.kind !== 'applied' || !FULL_ID.test(create.value))
        throw new CustodyFault('create-unconfirmed');
      const created = await this.inspect(window, { id: create.value });
      if (!created || created.state !== 'created') throw new CustodyFault('create-unconfirmed');
      const started = await window.wait(
        this.mutate(window, this.startMutation, (connection) =>
          connection.start(created.id, window.signal)
        )
      );
      if (started.kind !== 'applied') throw new CustodyFault('start-unconfirmed');
      const running = await this.inspect(window, { id: created.id });
      if (running?.state !== 'running') throw new CustodyFault('start-unconfirmed');
      window.check();
      return { kind: 'running', containerId: created.id };
    } catch (error) {
      void this.stopAndJoin();
      return { kind: 'not-started', reason: faultOf(error) };
    } finally {
      window.finish();
    }
  }

  private async createWithAdmission(
    window: OperationWindow,
    workload: Workload
  ): Promise<DockerMutationResult<string>> {
    const request = { name: this.name, labels: this.labels, workload };
    const issue = () =>
      window.wait(
        this.mutate(window, this.create, (connection) => connection.create(request, window.signal))
      );
    const first = await issue();
    const recover = this.options.recoverMissingImage;
    if (!recover || first.kind !== 'not-applied' || first.reason !== 'image-missing') return first;

    await window.wait(
      this.withDaemon(window, (connection) => recover(connection, workload, window.signal))
    );
    window.check();
    // Cleanup must observe the second attempt as soon as it can reach the daemon.
    this.create = { issued: false };
    return issue();
  }

  private async withDaemon<T>(
    window: OperationWindow,
    use: (connection: SelectedDockerConnection<Workload>) => Promise<T>
  ): Promise<T> {
    window.check();
    const connection = await this.options.transport.open(window.signal);
    let closed = false;
    const close = () => {
      if (!closed) {
        closed = true;
        connection.close();
      }
    };
    window.signal.addEventListener('abort', close, { once: true });
    try {
      window.check();
      if (
        connection.endpointIdentity !== this.pin.endpointIdentity ||
        connection.daemonIdentity !== this.pin.daemonIdentity
      )
        throw new CustodyFault('daemon-changed');
      return await use(connection);
    } finally {
      window.signal.removeEventListener('abort', close);
      close();
    }
  }

  private async mutate<T>(
    window: OperationWindow,
    attempt: ObservedMutation<T>,
    apply: (connection: SelectedDockerConnection<Workload>) => Promise<DockerMutationResult<T>>
  ): Promise<DockerMutationResult<T>> {
    try {
      attempt.result = await this.withDaemon(window, (connection) => {
        window.check();
        attempt.issued = true;
        return apply(connection);
      });
    } catch (error) {
      if (!attempt.issued) throw error;
      attempt.result = { kind: 'unknown' };
    }
    return attempt.result;
  }

  private knownId(): string | undefined {
    const response = this.create.result;
    const reportedId =
      response?.kind === 'applied' && FULL_ID.test(response.value) ? response.value : undefined;
    if (this.verifiedId && reportedId && this.verifiedId !== reportedId)
      throw new CustodyFault('container-mismatch');
    return this.verifiedId ?? reportedId;
  }

  private async inspect(
    window: OperationWindow,
    target: DockerContainerTarget
  ): Promise<DockerContainerState | null> {
    const result = await window.wait(
      this.withDaemon(window, (connection) => connection.inspect(target, window.signal))
    );
    if (!result) return null;
    const id = this.knownId();
    if (
      !FULL_ID.test(result.id) ||
      (id !== undefined && result.id !== id) ||
      result.name !== this.name ||
      Object.entries(this.labels).some(([key, value]) => result.labels[key] !== value)
    )
      throw new CustodyFault('container-mismatch');
    this.verifiedId = result.id;
    return result;
  }

  private async reconcile(retain: boolean): Promise<DockerCustodyCleanup> {
    if (!this.create.issued) return { kind: 'never-acquired' };
    const window = new OperationWindow(this.cleanupDeadline);
    try {
      while (true) {
        window.check();
        if (this.create.result?.kind === 'not-applied') return { kind: 'never-acquired' };
        const id = this.knownId();
        const object = await this.inspect(window, id ? { id } : { name: this.name });
        const startPending =
          this.startMutation.issued &&
          (!this.startMutation.result || this.startMutation.result.kind === 'unknown');
        if (!object && id && !startPending) return { kind: 'removed', containerId: id };
        // Absence by name is provisional. A nonrunning object may still receive an in-flight start.
        if (object && (!startPending || object.state === 'running'))
          return await this.finishCleanup(window, object, retain);
        await window.waitForObservation();
      }
    } catch (error) {
      return { kind: 'cleanup-uncertain', reason: faultOf(error) };
    } finally {
      window.finish();
    }
  }

  private async finishCleanup(
    window: OperationWindow,
    object: DockerContainerState,
    retain: boolean
  ): Promise<DockerCustodyCleanup> {
    const { id } = object;
    if (!isStopped(object)) await this.requestStop(window, id);
    const observed = await this.inspect(window, { id });
    if (retain)
      return observed && isStopped(observed)
        ? { kind: 'retained-stopped', containerId: id }
        : { kind: 'cleanup-uncertain', reason: 'cleanup-unconfirmed' };
    if (observed) {
      const removal = this.withDaemon(window, (connection) => {
        if (this.knownId() !== id) throw new CustodyFault('container-mismatch');
        return connection.remove(id, window.signal);
      });
      // The mutation response alone never supplies the cleanup receipt.
      await window.wait(removal.catch(() => undefined));
      if (await this.inspect(window, { id }))
        return { kind: 'cleanup-uncertain', reason: 'cleanup-unconfirmed' };
    }
    return { kind: 'removed', containerId: id };
  }

  private async requestStop(cleanup: OperationWindow, id: string): Promise<void> {
    const now = performance.now();
    const deadline = Math.min(now + STOP_GRACE_MS, this.cleanupDeadline);
    const stop = new OperationWindow(deadline, cleanup.signal);
    try {
      await stop.wait(
        this.withDaemon(stop, (connection) => {
          if (this.knownId() !== id) throw new CustodyFault('container-mismatch');
          return connection.stop(id, deadline - now, stop.signal);
        })
      );
    } catch {
      // Use the remaining cleanup window to observe the exact object before proceeding.
    } finally {
      stop.finish();
    }
  }

  private async observeCleanup(
    cleanup: Promise<DockerCustodyCleanup>,
    deadline: number
  ): Promise<DockerCustodyCleanup> {
    const window = new OperationWindow(deadline);
    try {
      return await window.wait(cleanup);
    } catch (error) {
      return { kind: 'cleanup-uncertain', reason: faultOf(error) };
    } finally {
      window.finish();
    }
  }
}
