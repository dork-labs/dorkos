/**
 * Sends a thread load: refuses a profile that can't fit, waits for a place, and
 * requires the binary to acknowledge the named profile before any model turn.
 *
 * Slow loads must not pile up. A load makes Codex look through every skill,
 * each in a sandbox of its own, and a load DorkOS stopped waiting for keeps
 * going inside Codex. So:
 *
 * - at most {@link MAX_LOADS_AT_ONCE} loads run at once per Codex home; the
 *   rest wait, and their time starts when they do;
 * - after a load times out, that home and folder rest before another is sent:
 *   one minute, then twice as long each time, up to ten. A load that works
 *   ends it.
 *
 * @module services/runtimes/codex/policy/profile-load
 */
import { refuseLongMacProfile } from './mac-profile-size.js';
import type { CodexAppServerProcess } from '../app-server/process-pool.js';
import { CodexRpcTimeoutError } from '../app-server/protocol/errors.js';
import type {
  ThreadLoadOverrides,
  ThreadLoadResult,
  ThreadStartParams,
  ThreadResumeParams,
} from '../app-server/protocol/methods.js';

/**
 * How many loads one Codex home runs at once.
 *
 * @internal Exported for testing.
 */
export const MAX_LOADS_AT_ONCE = 2;
/**
 * How long a load waits for a place before the chat is told to try again.
 *
 * @internal Exported for testing.
 */
export const LONGEST_WAIT_MS = 2 * 60_000;
const FIRST_REST_MS = 60_000;
const LONGEST_REST_MS = 10 * 60_000;

/** Raised for a load that timed out, and for one tried again too soon. */
export class CodexLoadRestingError extends Error {
  /**
   * Construct with how long to wait.
   *
   * @param waitMs - How long until a load is sent again.
   * @param cause - The timeout, when this is the load that timed out.
   */
  constructor(
    readonly waitMs: number,
    cause?: unknown
  ) {
    const minutes = Math.max(1, Math.ceil(waitMs / 60_000));
    super(
      `Codex took too long to start here. Try again in ${minutes === 1 ? 'a minute' : `${minutes} minutes`}.`,
      { cause }
    );
    this.name = 'CodexLoadRestingError';
  }
}

/**
 * Raised when a load waited its turn and the process it was for was given up
 * meanwhile. Nothing was sent and nothing rests: a new process can take it.
 */
export class CodexProcessGivenUpError extends Error {
  /** Construct with the copy a person reads, should it ever reach one. */
  constructor() {
    super('Codex took too long to start here. Try again.');
    this.name = 'CodexProcessGivenUpError';
  }
}

/**
 * Whether a load was held back or timed out, so its process takes no new turn.
 *
 * @param err - What the load threw.
 */
export function loadHeldBack(err: unknown): boolean {
  return err instanceof CodexProcessGivenUpError || err instanceof CodexLoadRestingError;
}

/** The loads of every Codex home this server runs. */
export class CodexLoadGuard {
  private readonly rests = new Map<string, { until: number; lengthMs: number }>();
  private readonly running = new Map<string, number>();
  private readonly waiting = new Map<string, Array<() => void>>();

  /**
   * Construct an empty guard.
   *
   * @param now - The clock.
   */
  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Refuse while a home and folder rest.
   *
   * @param home - The `CODEX_HOME`.
   * @param folder - The chat's folder.
   * @throws {CodexLoadRestingError} While it rests.
   */
  assertRested(home: string, folder: string): void {
    const waitMs = (this.rests.get(`${home}\0${folder}`)?.until ?? 0) - this.now();
    if (waitMs > 0) throw new CodexLoadRestingError(waitMs);
  }

  /**
   * Run one load in its turn.
   *
   * @param home - The `CODEX_HOME`.
   * @param folder - The chat's folder.
   * @param load - Sends the load.
   * @param onTimeout - Called when it timed out, before this rejects.
   */
  async run<T>(
    home: string,
    folder: string,
    load: () => Promise<T>,
    onTimeout: () => void
  ): Promise<T> {
    await this.enter(home);
    try {
      // The one before may have timed out while this waited.
      this.assertRested(home, folder);
      const result = await load();
      this.rests.delete(`${home}\0${folder}`);
      return result;
    } catch (err) {
      if (!(err instanceof CodexRpcTimeoutError)) throw err;
      const key = `${home}\0${folder}`;
      const last = this.rests.get(key)?.lengthMs;
      const lengthMs = last === undefined ? FIRST_REST_MS : Math.min(last * 2, LONGEST_REST_MS);
      this.rests.set(key, { until: this.now() + lengthMs, lengthMs });
      onTimeout();
      throw new CodexLoadRestingError(lengthMs, err);
    } finally {
      this.leave(home);
    }
  }

  private async enter(home: string): Promise<void> {
    const running = this.running.get(home) ?? 0;
    if (running < MAX_LOADS_AT_ONCE) {
      this.running.set(home, running + 1);
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const go = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        const line = this.waiting.get(home) ?? [];
        this.waiting.set(
          home,
          line.filter((next) => next !== go)
        );
        reject(new CodexLoadRestingError(FIRST_REST_MS));
      }, LONGEST_WAIT_MS);
      this.waiting.set(home, [...(this.waiting.get(home) ?? []), go]);
    });
  }

  /** Hand the place to the next in line, or give it back. */
  private leave(home: string): void {
    const next = this.waiting.get(home)?.shift();
    if (next) return next();
    this.waiting.delete(home);
    const running = (this.running.get(home) ?? 1) - 1;
    if (running > 0) this.running.set(home, running);
    else this.running.delete(home);
  }
}

/** The server-wide guard. */
export const codexLoadGuard = new CodexLoadGuard();

/** What a load needs from the process it runs in. */
export type LoadProcess = Pick<
  CodexAppServerProcess,
  'client' | 'spec' | 'abandonLoad' | 'isAbandoned'
>;

/** Start a protected thread and verify its effective profile. */
export function loadWithProtectedProfile(
  process: LoadProcess,
  method: 'thread/start',
  params: ThreadStartParams,
  guard?: CodexLoadGuard
): Promise<ThreadLoadResult>;
/** Resume or fork a protected thread and verify its effective profile. */
export function loadWithProtectedProfile(
  process: LoadProcess,
  method: 'thread/resume' | 'thread/fork',
  params: ThreadResumeParams,
  guard?: CodexLoadGuard
): Promise<ThreadLoadResult>;
/** No absent or mismatched acknowledgment is accepted as protection. */
export async function loadWithProtectedProfile(
  process: LoadProcess,
  method: 'thread/start' | 'thread/resume' | 'thread/fork',
  params: ThreadLoadOverrides | ThreadResumeParams,
  guard: CodexLoadGuard = codexLoadGuard
): Promise<ThreadLoadResult> {
  refuseLongMacProfile(params.config, process.spec.env);
  const result = await guard.run(
    process.spec.codexHome,
    params.cwd,
    () => {
      // Given up while this waited: Codex is stuck there, so send it nothing.
      if (process.isAbandoned) throw new CodexProcessGivenUpError();
      return process.client.request(method, params);
    },
    () => process.abandonLoad()
  );
  if (result.activePermissionProfile?.id !== params.permissions) {
    throw new Error('Codex did not confirm file protection. Update Codex and try again.');
  }
  return result;
}
