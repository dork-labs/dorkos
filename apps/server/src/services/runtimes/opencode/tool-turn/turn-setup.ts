/**
 * The part of an OpenCode turn before anything is sent: the sidecar made right for who pays, the
 * OpenCode session found or created, its client, and the folder OpenCode stored for it.
 *
 * **It can be slow.** On a fresh computer OpenCode's first `session.create` installs a package
 * before it answers, which has taken minutes. Nothing else reports progress in that time, so the
 * turn says so itself ({@link waitForSetup}): one status line after {@link SETUP_NOTICE_DELAY_MS}
 * (a normal start never sees it), then again about every {@link SETUP_NOTICE_INTERVAL_MS}. Each one
 * is a turn event, so the stall guard (`services/session/stall-guard.ts`) counts it as activity and
 * does not end a turn that is only getting ready. {@link SETUP_CAP_MS} bounds the wait instead.
 *
 * **It can be stopped, and a stopped setup never sends.** The turn's one `AbortController` is made
 * here, before the first step, and the runtime keeps it for the running turn, so a Stop at any
 * point reaches it. A Stop while setting up ends the turn at once; the work still in flight checks
 * the signal after each step and goes no further. Before this, a Stop that came during setup found
 * no turn to stop, and the prompt went out once setup finished, into a turn nobody was reading: a
 * tool ask it raised then waited for an answer that never came.
 *
 * @module services/runtimes/opencode/tool-turn/turn-setup
 */
import type { OpencodeClient } from '@opencode-ai/sdk';
import type { StreamEvent } from '@dorkos/shared/types';
import { MODEL_WAIT_LIVENESS_INTERVAL_MS } from '../runtime-constants.js';
import type { OpenCodeSidecarPlan } from '../credits-sidecar.js';
import { switchPendingEvent } from '../credits-sidecar.js';
import { ProjectPluginsRefusedError } from '../messaging/project-plugin-guard.js';
import { TURN_NOT_STARTED_CODE } from '@dorkos/shared/constants';
import type { TurnRefusal } from '../../../session/launch/turn-not-started.js';

/**
 * How long setup may run before the chat says OpenCode is getting ready.
 *
 * @internal Exported for testing.
 */
export const SETUP_NOTICE_DELAY_MS = 5_000;

/**
 * How often the getting-ready line is said again: the cadence of the model-wait signal.
 *
 * @internal Exported for testing.
 */
export const SETUP_NOTICE_INTERVAL_MS = MODEL_WAIT_LIVENESS_INTERVAL_MS;

/**
 * How long setup may run in all before the turn ends unsent.
 *
 * @internal Exported for testing.
 */
export const SETUP_CAP_MS = 10 * 60_000;

/**
 * What the chat says while setup is slow.
 *
 * @internal Exported for testing.
 */
export const SETUP_SLOW_MESSAGE =
  'OpenCode is getting ready. The first message can take a few minutes.';

/**
 * What the person reads when setup ran past {@link SETUP_CAP_MS}.
 *
 * @internal Exported for testing.
 */
export const SETUP_TIMED_OUT_MESSAGE =
  'OpenCode didn’t finish getting ready. Check your connection, then send it again.';

/** A turn started but not yet tracked as active. Identity-compared. */
export interface SettingUpTurn {
  /** The DorkOS session the turn is for. */
  readonly sessionId: string;
  /** The folder the turn was started in. */
  readonly cwd: string;
  /** The turn's one Stop, kept by the running turn once setup is done. */
  readonly controller: AbortController;
}

/** What setup found, which the running turn uses. */
export interface TurnSetup {
  /** What the sidecar runs this turn on. */
  readonly plan: OpenCodeSidecarPlan;
  /** The OpenCode session the turn is sent to. */
  readonly ocSessionId: string;
  /** The sidecar client. */
  readonly client: OpencodeClient;
  /** The folder OpenCode stored for the session (the demux key). */
  readonly directory: string;
}

/** The setup steps, in order, as the runtime does each one. */
export interface TurnSetupSteps {
  /** Make the sidecar right for who pays; throws a refusal when it cannot be. */
  prepareSidecar(): Promise<OpenCodeSidecarPlan>;
  /** Find or create the OpenCode session. */
  resolveSession(): Promise<string>;
  /** The sidecar client. */
  getClient(): Promise<OpencodeClient>;
  /** Tell the sidecar's shells which chat this is. */
  bindEnvironment(ocSessionId: string): Promise<void> | undefined;
  /** The folder OpenCode stored for the session. */
  directoryOf(client: OpencodeClient, ocSessionId: string): Promise<string>;
  /** Refuse a folder with a project's own plugins in it. */
  assertNoPlugins(directory: string): void;
  /** Give the setting-up mark back, once, when setup ends without a running turn. */
  release(): void;
  /** The credits refusal an error stands for, if any: a front-door check the runtime hands in. */
  creditsRefusal(err: unknown): StreamEvent | null | undefined;
}

/** How a setup wait ended. */
type SetupEnd<T> = { kind: 'ready'; value: T } | { kind: 'stopped' } | { kind: 'timed-out' };

/** The timing of {@link waitForSetup}; a test seam. */
export interface SetupTiming {
  /** Quiet time before the first getting-ready line. */
  noticeDelayMs: number;
  /** Time between later lines. */
  intervalMs: number;
  /** Time before setup is given up. */
  capMs: number;
}

const SETUP_TIMING: SetupTiming = {
  noticeDelayMs: SETUP_NOTICE_DELAY_MS,
  intervalMs: SETUP_NOTICE_INTERVAL_MS,
  capMs: SETUP_CAP_MS,
};

/** Race sentinel: the notice interval passed with setup still running. */
const TICK = Symbol('setup-tick');

/** Run the steps, going no further once the turn is stopped. */
async function runSteps(steps: TurnSetupSteps, signal: AbortSignal): Promise<TurnSetup> {
  const plan = await steps.prepareSidecar();
  signal.throwIfAborted();
  const ocSessionId = await steps.resolveSession();
  signal.throwIfAborted();
  const client = await steps.getClient();
  signal.throwIfAborted();
  await steps.bindEnvironment(ocSessionId);
  signal.throwIfAborted();
  const directory = await steps.directoryOf(client, ocSessionId);
  signal.throwIfAborted();
  // The prompt goes to the session's STORED folder (Security M2, #3764).
  steps.assertNoPlugins(directory);
  return { plan, ocSessionId, client, directory };
}

/** A promise that settles `stopped` when `signal` aborts, and its unhook. */
function whenStopped(signal: AbortSignal): [Promise<{ kind: 'stopped' }>, () => void] {
  let onAbort = (): void => undefined;
  const stopped = new Promise<{ kind: 'stopped' }>((resolve) => {
    onAbort = () => resolve({ kind: 'stopped' });
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  return [stopped, () => signal.removeEventListener('abort', onAbort)];
}

/** A promise that settles with `value` after `ms`, and its cancel. */
function after<T>(ms: number, value: T): [Promise<T>, () => void] {
  let timer: NodeJS.Timeout | undefined;
  const settled = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(value), ms);
  });
  return [settled, () => clearTimeout(timer)];
}

/**
 * Wait for `work`, saying the turn is getting ready while it is slow. Ends `ready` with its value,
 * `stopped` as soon as `signal` aborts, or `timed-out` past the cap; a `work` that throws throws
 * here. Work left running after a stop or the cap is detached, never awaited.
 *
 * @param work - The setup in flight.
 * @param signal - The turn's Stop.
 * @param timing - When to speak and when to give up; a test seam.
 */
async function* waitForSetup<T>(
  work: Promise<T>,
  signal: AbortSignal,
  timing: SetupTiming = SETUP_TIMING
): AsyncGenerator<StreamEvent, SetupEnd<T>> {
  // Work left running after a stop or the cap may still fail, with nobody awaiting it.
  work.catch(() => undefined);
  const ready = work.then((value): SetupEnd<T> => ({ kind: 'ready', value }));
  const [stopped, unhook] = whenStopped(signal);
  const [capped, uncap] = after<SetupEnd<T>>(timing.capMs, { kind: 'timed-out' });
  let wait = timing.noticeDelayMs;
  try {
    for (;;) {
      const [tick, untick] = after(wait, TICK);
      const winner = await Promise.race([ready, stopped, capped, tick]).finally(untick);
      if (winner !== TICK) return winner;
      yield { type: 'system_status', data: { message: SETUP_SLOW_MESSAGE } };
      wait = timing.intervalMs;
    }
  } finally {
    unhook();
    uncap();
  }
}

/** The event a refused setup ends on, or `undefined` for an error that is not a refusal. */
function refusalOf(err: unknown, steps: TurnSetupSteps): StreamEvent | undefined {
  if (err instanceof ProjectPluginsRefusedError) return err.event;
  return switchPendingEvent(err) ?? steps.creditsRefusal(err) ?? undefined;
}

/** What a turn that ended before sending says: a quiet end on a Stop, an error past the cap. */
function* endedUnsent(sessionId: string, end: SetupEnd<TurnSetup>): Generator<StreamEvent> {
  if (end.kind === 'timed-out') {
    // The not-started pair `session/launch/turn-not-started.ts` builds, made here so the
    // runtime adds no import of session code (the import-boundary ratchet).
    const reason: TurnRefusal = 'runtime-not-ready';
    yield {
      type: 'error',
      data: {
        message: SETUP_TIMED_OUT_MESSAGE,
        code: TURN_NOT_STARTED_CODE,
        reason,
        category: 'execution_error',
      },
    };
    yield { type: 'done', data: { sessionId } };
    return;
  }
  yield { type: 'done', data: { sessionId } };
}

/**
 * Set up one turn: run the steps under the turn's Stop and the cap, saying it is getting ready
 * while slow. Returns what setup found, or `undefined` when the turn ended first (stopped, past the
 * cap, or refused), having yielded what the person reads. The setting-up mark is given back on
 * every ending but `ready` (the runtime hands it over to the running turn), before anything ends
 * the turn, and also when the consumer stops reading mid-wait.
 *
 * @param turn - The setting-up turn, with its Stop.
 * @param steps - The setup steps.
 * @param timing - When to speak and when to give up; a test seam.
 */
export async function* setUpOpenCodeTurn(
  turn: SettingUpTurn,
  steps: TurnSetupSteps,
  timing: SetupTiming = SETUP_TIMING
): AsyncGenerator<StreamEvent, TurnSetup | undefined> {
  const { signal } = turn.controller;
  let end: SetupEnd<TurnSetup> | undefined;
  let refusal: StreamEvent | undefined;
  try {
    end = yield* waitForSetup(runSteps(steps, signal), signal, timing);
    // A Stop that landed as the last step finished was already answered `closed`: honor it.
    if (end.kind === 'ready' && signal.aborted) end = { kind: 'stopped' };
  } catch (err) {
    refusal = refusalOf(err, steps);
    if (!refusal) throw err;
  } finally {
    if (end?.kind !== 'ready') {
      // Whatever is still in flight stops at its next step and sends nothing.
      turn.controller.abort();
      steps.release();
    }
  }
  if (end?.kind === 'ready') return end.value;
  if (refusal) yield refusal;
  else if (end) yield* endedUnsent(turn.sessionId, end);
  return undefined;
}
