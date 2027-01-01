/**
 * The machine-wide load gate (DOR-4209): a heavy shell job waits here, in one
 * first-come line shared by every agent and every DorkOS process on the machine,
 * until the machine is quiet enough and a slot is free.
 *
 * The gate only ever makes a job wait. It decides nothing about whether a job
 * may run: a job that has waited `hardCapMinutes` runs anyway, and a job a
 * person lets through runs now. When the shared folder cannot be used (a full
 * disk, a broken folder), jobs wait in this server's own line instead
 * ({@link LocalLine}): one at a time, the load limit and the hard cap still
 * applied, so a failure never lets every waiting job through at once. When even
 * that fails (the settings cannot be read), the job runs. Each kind of failure
 * is logged once, naming no command. Jobs that ran through either fallback
 * report the outcome `gate-error`.
 *
 * What a waiting job is told about the line is counts only: its place, how many
 * are ahead, the load and the limit. It never learns which agents are ahead or
 * what they are running. Which agent and chat a job is for is kept here, in this
 * server's memory, for the person's own list ({@link LoadGate.waitingJobs}); the
 * shared folder never holds it.
 *
 * A job no hold could reach before it ran (a Codex command nobody was asked about, DOR-4743) is
 * counted instead: {@link LoadGate.occupy} takes it a slot at once, so the jobs behind it wait for
 * it, and {@link LoadGate.waitWhileBusy} lets a runtime hold back new work that could start more.
 *
 * @module services/core/load-gate/load-gate
 */
import type { LoadGateSettings } from '@dorkos/shared/config-schema';
import { logger } from '../../../lib/logger.js';
import { abortError, createChatTurns } from './chat-turns.js';
import { classifyCommand } from './heavy-classifier.js';
import { createJobActions, type LoadGateJobActions } from './job-actions.js';
import { JOB_LABEL } from './job-label.js';
import { LocalLine, type LocalPlace } from './local-line.js';
import { systemLoadSource, type LoadSource } from './load-source.js';
import { roomForAnother } from './memory-room.js';
import {
  DEFAULT_LEASE_MS,
  TicketQueue,
  type AcquireLimits,
  type AcquireResult,
  type LineJob,
  type Ticket,
  type TicketPriority,
} from './ticket-queue.js';
import type { HolderProbe } from './holder-identity.js';

const MS_PER_MINUTE = 60_000;
/** How often a waiting job checks again, and a running job refreshes its slot. */
export const DEFAULT_POLL_MS = 5_000;
/** How often a waiting job's caller hears how the wait is going. */
const DEFAULT_NOTICE_EVERY_MS = 60_000;
/** A record lasts this many polls without a heartbeat, and never less than the default lease. */
const LEASE_POLLS = 3;
/**
 * How long past the hard cap a running job's slot refreshes itself. By then it
 * has outlived every wait the gate would ever impose, so a slot nobody released
 * stops being kept fresh and the lease frees it. A job that really runs longer
 * keeps its slot by calling {@link HeldSlot.heartbeat}.
 */
const AUTO_BEAT_MARGIN_MS = DEFAULT_LEASE_MS;

/** How a waiting job is doing, as the job's own caller sees it. Counts only. */
export interface WaitStatus {
  /** Its place in line, counting from 1. */
  position: number;
  /** How many waiting jobs are ahead of it. */
  aheadCount: number;
  /** The five-minute load average now. */
  load: number;
  /** The load at or above which jobs wait. */
  maxLoad: number;
  /** How long it has waited so far. */
  waitedMs: number;
  /** Whether it has waited past `maxWaitMinutes`, when a person should hear about it. */
  pastMaxWait: boolean;
}

/**
 * Why a job is running: its turn came (or the gate is off), a person let it
 * through, it reached the hard cap, or the shared queue failed and it ran
 * through a fallback.
 *
 * @internal Exported for testing.
 */
export type WaitOutcome = 'ran' | 'let-through' | 'hard-cap' | 'gate-error';

/** A job that may run now. Call `release` when it finishes, however it finishes. */
export interface HeldSlot {
  /** How long it waited. */
  waitedMs: number;
  /** Why it is running. */
  outcome: WaitOutcome;
  /**
   * Refresh the slot's heartbeat now. The slot refreshes itself every poll until
   * a while past the hard cap; a job still running after that calls this.
   *
   * @returns `false` once the slot is released or was taken back from this job.
   */
  heartbeat: () => boolean;
  /** Give the slot back. Safe to call more than once; never throws. */
  release: () => void;
}

/** Who a job is for, kept in this server's memory only. */
export interface JobOwner {
  /** For the person's own list of waiting jobs only. */
  agentName?: string;
  /** For the person's own list of waiting jobs only. */
  chatId?: string;
  /** For the person's own list of waiting jobs only. */
  chatTitle?: string;
}

/** What a caller says about the heavy job it wants to run. */
export interface WaitRequest extends JobOwner {
  /** The program label from the classifier, such as `pnpm`. Never command text. */
  job: string;
  /** Defaults to `normal`. */
  priority?: TicketPriority;
}

/**
 * A waiting job as the person sees it: the shared ticket, and who it is for
 * when this server knows. `ownedHere` says whether this server queued it; for
 * one it did, `job` is the label this server kept, not the one in the file.
 */
export type WaitingJob = Ticket & JobOwner & { ownedHere: boolean };

/** What this server keeps about a job it queued. */
type KeptOwner = JobOwner & { job: string };

/** How one wait is run. */
export interface WaitOptions {
  /** Stops the wait: the ticket leaves the line and the wait rejects with an `AbortError`. */
  signal?: AbortSignal;
  /** Hears how the wait is going: once when it starts waiting, then every minute or so. */
  onWait?: (status: WaitStatus) => void | Promise<void>;
}

/**
 * How a wait for the computer to calm down is doing, as its caller sees it. Counts only.
 *
 * @internal Exported for testing.
 */
export type BusyStatus = Pick<WaitStatus, 'load' | 'maxLoad' | 'waitedMs'>;

/** How one {@link LoadGate.waitWhileBusy} is run. */
interface BusyWaitOptions {
  /** Stops the wait: it rejects with an `AbortError`. */
  signal?: AbortSignal;
  /** Hears how the wait is going: once when it starts waiting, then every minute or so. */
  onWait?: (status: BusyStatus) => void | Promise<void>;
}

/** Everything the gate reads, each replaceable in tests. */
export interface LoadGateOptions {
  /** The current `runtimes.loadGate` settings, read again on every check. */
  config: () => LoadGateSettings;
  /** The shared queue folder; defaults to `/tmp/dorkos-load-gate-<uid>`. */
  dir?: string;
  /** How busy the machine is. */
  loadSource?: LoadSource;
  /** The wall clock. */
  now?: () => number;
  /** A monotonic clock the lease is timed on. */
  monoNow?: () => number;
  /** How often a waiting job checks again. */
  pollMs?: number;
  /** How often `onWait` is called while a job waits. */
  noticeEveryMs?: number;
  /** How the gate pauses between checks. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Process facts, for telling live owners from gone ones. */
  probe?: HolderProbe;
  /** Where the gate writes its few log lines. None carries command text. */
  log?: (line: string) => void;
}

/** The machine-wide load gate, and a person's actions on its waiting jobs. */
export interface LoadGate extends LoadGateJobActions {
  /**
   * Wait until a heavy job may run.
   *
   * @param request - The job's program label and who it is for.
   * @param options - Cancellation and progress.
   */
  waitForSlot(request: WaitRequest, options?: WaitOptions): Promise<HeldSlot>;
  /**
   * Classify a command and wait only if it is heavy. Calls with the same `shareKey` share one
   * turn: a call never waits behind a slot or a place in line its own thread already has, and the
   * slot comes back when the last of them gives its share back (`chat-turns.ts`).
   *
   * @param command - The shell command line.
   * @param request - Who it is for, and which thread it belongs to; the job label comes from the
   *   classifier.
   * @param options - Cancellation and progress.
   * @returns The held slot, or `null` when the command is light or the gate is off.
   */
  gateIfHeavy(
    command: string,
    request: JobOwner & { priority?: TicketPriority; shareKey?: string },
    options?: WaitOptions
  ): Promise<HeldSlot | null>;
  /**
   * Count a heavy job that is already running, one no hold could reach before it started (a Codex
   * command nobody was asked about, DOR-4743). It takes a slot now, never waiting, past the load
   * limit and the slot count: the job runs whatever the line says, and the jobs behind it wait for
   * it as for any other. With a `shareKey` it shares its thread's turn, as `gateIfHeavy` does.
   *
   * @param command - The shell command line.
   * @param request - Which thread it belongs to.
   * @returns The slot to give back when the job ends, or `null` when it is light or the gate is off.
   */
  occupy(command: string, request?: { shareKey?: string }): HeldSlot | null;
  /**
   * Wait while the computer is busy (the load at or above `maxLoad`) and `busy` says so. Returns
   * at once when either is not so, or the gate is off. It is for new work a person asked for (a
   * reply), not a heavy job, so it waits no longer than `maxWaitMinutes`, not the hard cap; and it
   * fails open: when the settings or the load cannot be read, it returns.
   *
   * @param busy - The caller's own reason to wait, read again on every check.
   * @param options - Cancellation and progress.
   */
  waitWhileBusy(busy: () => boolean, options?: BusyWaitOptions): Promise<void>;
  /**
   * Every waiting job, with who it is for where this server queued it. For the
   * person's own list only: never hand it to an agent.
   */
  waitingJobs(): WaitingJob[];
  /**
   * The owner of every job waiting or running in the line, whichever process
   * queued it. Empty when the shared folder cannot be read. Never throws.
   */
  lineJobs(): LineJob[];
}

/** One line a job can wait in: the shared one, or this server's own. */
interface Line {
  /** Start the job now if it may, returning its slot. */
  attempt(settings: LoadGateSettings, load: number, waitedMs: number): HeldSlot | null;
  /** Start it regardless: the hard cap. */
  force(settings: LoadGateSettings, waitedMs: number): HeldSlot;
  /** Its place, counting from 1, or 0 when it has none this instant. */
  position(): number;
  /** Leave without starting. Never throws. */
  leave(): void;
}

/**
 * Whether `error` is a stopped wait.
 *
 * @param error - What a wait rejected with.
 */
export const isAbortError = (error: unknown): boolean =>
  (error as Error | undefined)?.name === 'AbortError';

/**
 * A short, fixed name for what went wrong, for a runtime's log: the error's class, never its
 * message, which could carry a path or a command.
 *
 * @param error - What a wait rejected with.
 */
export const errorName = (error: unknown): string =>
  error instanceof Error && /^\w{1,40}$/.test(error.name) ? error.name : 'unknown';

/** A short, fixed name for what went wrong: an error code or class, never a message. */
function errorKind(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (typeof code === 'string' && /^[A-Z0-9_]{1,32}$/.test(code)) return code;
  return error instanceof Error && /^\w{1,40}$/.test(error.name) ? error.name : 'unknown';
}

/** How a log line names a job: its program, or nothing when the label is not one. */
const jobPhrase = (job: string): string => (JOB_LABEL.test(job) ? `A ${job} job` : 'A heavy job');

/**
 * The wait after which a job runs anyway. The notice always comes first, so a
 * hard cap below `maxWaitMinutes` is read as `maxWaitMinutes`.
 *
 * @param settings - The load-gate settings in force.
 */
export const hardCapMs = (settings: LoadGateSettings): number =>
  Math.max(settings.hardCapMinutes, settings.maxWaitMinutes) * MS_PER_MINUTE;

/** Wait `ms`, or reject at once with an `AbortError` when `signal` fires. */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** A slot that holds nothing in the shared folder; `release` runs `onRelease` once. */
function plainSlot(outcome: WaitOutcome, waitedMs: number, onRelease = (): void => {}): HeldSlot {
  let released = false;
  return {
    waitedMs,
    outcome,
    heartbeat: () => !released,
    release: () => {
      if (released) return;
      released = true;
      onRelease();
    },
  };
}

/**
 * Create the load gate. Nothing touches the disk until the first heavy job asks.
 *
 * @param options - The settings getter, and anything a test replaces.
 */
export function createLoadGate(options: LoadGateOptions): LoadGate {
  const loadSource = options.loadSource ?? systemLoadSource;
  const now = options.now ?? Date.now;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const noticeEveryMs = options.noticeEveryMs ?? DEFAULT_NOTICE_EVERY_MS;
  const sleep = options.sleep ?? abortableSleep;
  const log = options.log ?? ((line: string) => logger.warn(line));
  const leaseMs = Math.max(DEFAULT_LEASE_MS, LEASE_POLLS * pollMs);
  const owners = new Map<string, KeptOwner>();
  const local = new LocalLine();
  const failuresLogged = new Set<string>();
  let queue: TicketQueue | undefined;

  const openQueue = (): TicketQueue =>
    (queue ??= new TicketQueue({
      ...(options.dir === undefined ? {} : { dir: options.dir }),
      ...(options.probe === undefined ? {} : { probe: options.probe }),
      ...(options.monoNow === undefined ? {} : { monoNow: options.monoNow }),
      now,
      leaseMs,
      log,
    }));

  /** Log a failure once per kind until the shared queue works again. */
  const noteFailure = (consequence: string, error: unknown): void => {
    const kind = errorKind(error);
    if (failuresLogged.has(`${consequence}:${kind}`)) return;
    failuresLogged.add(`${consequence}:${kind}`);
    log(`[LoadGate] ${consequence} (${kind})`);
  };

  /** Take a ticket out of line, swallowing any failure so it never hides the reason it left. */
  const leaveQuietly = (ticket: Ticket): void => {
    owners.delete(ticket.id);
    try {
      openQueue().release(ticket);
    } catch {
      // The folder failing too; other readers let it go once it is quiet.
    }
  };

  const heldSlot = (
    ticket: Ticket,
    outcome: WaitOutcome,
    waitedMs: number,
    settings: LoadGateSettings
  ): HeldSlot => {
    const held = openQueue();
    owners.delete(ticket.id);
    const beatUntil = now() + hardCapMs(settings) + AUTO_BEAT_MARGIN_MS;
    let released = false;
    let taken = false;
    const beat = (): boolean => {
      if (released || taken) return false;
      if (held.beat(ticket)) return true;
      taken = true;
      log(`[LoadGate] ${jobPhrase(ticket.job)} lost its slot while it ran`);
      return false;
    };
    const timer = setInterval(() => {
      if (now() <= beatUntil) {
        if (!beat()) clearInterval(timer);
        return;
      }
      // Past the bound: stop keeping it fresh, and stop vouching for it here.
      clearInterval(timer);
      held.disown(ticket);
    }, pollMs);
    // A job's own process decides when it ends; this timer never keeps it alive.
    timer.unref?.();
    return {
      waitedMs,
      outcome,
      heartbeat: beat,
      release: () => {
        if (released) return;
        released = true;
        clearInterval(timer);
        try {
          held.release(ticket);
        } catch (error) {
          log(
            `[LoadGate] ${jobPhrase(ticket.job)} finished, but its slot was not given back (${errorKind(error)})`
          );
        }
      },
    };
  };

  const report = (onWait: WaitOptions['onWait'], status: WaitStatus): void => {
    const failed = (): void => log('[LoadGate] A wait progress handler failed');
    try {
      const result = onWait?.(status);
      if (result instanceof Promise) result.catch(failed);
    } catch {
      failed();
    }
  };

  /** One attempt to start, putting a ticket that went missing back in line first. */
  const acquireOnce = (ticket: Ticket, limits: AcquireLimits): AcquireResult => {
    const live = openQueue();
    live.beat(ticket);
    const first = live.tryAcquire(ticket, limits);
    if (first !== 'lost') return first;
    // Its file went (a lease missed while this process was busy, or a temp cleaner):
    // back in line at its own number, so it keeps its place and its start time.
    live.rejoin(ticket);
    return live.tryAcquire(ticket, limits);
  };

  const sharedLine = (ticket: Ticket): Line => ({
    attempt: (settings, load, waitedMs) => {
      let besides = -1;
      const result = acquireOnce(ticket, {
        slots: settings.slots,
        load,
        maxLoad: settings.maxLoad,
        roomForMore: (since) => {
          const room = roomForAnother(() => loadSource.memory(), since, now());
          besides = room ? since.length : -1;
          return room;
        },
      });
      // One line per job memory let in, so how often it happens can be counted.
      if (result === 'slot' && besides >= 0) {
        log(
          `[LoadGate] ${jobPhrase(ticket.job)} started beside ${besides} running: memory had room`
        );
      }
      if (result === 'slot') return heldSlot(ticket, 'ran', waitedMs, settings);
      if (result !== 'let-through') return null;
      // Not "by a person": any program running as this user can write the mark. The route a
      // person uses (`runtime-doors/this-computer-switches.ts`) is where who did it gets recorded.
      log(`[LoadGate] ${jobPhrase(ticket.job)} was let through`);
      return heldSlot(ticket, 'let-through', waitedMs, settings);
    },
    force: (settings, waitedMs) => {
      openQueue().forceAcquire(ticket);
      return heldSlot(ticket, 'hard-cap', waitedMs, settings);
    },
    position: () => openQueue().position(ticket),
    leave: () => leaveQuietly(ticket),
  });

  const localLine = (place: LocalPlace): Line => ({
    attempt: (settings, load, waitedMs) =>
      local.tryStart(place, load < settings.maxLoad)
        ? plainSlot('gate-error', waitedMs, () => local.finish())
        : null,
    force: (_settings, waitedMs) => {
      local.forceStart(place);
      return plainSlot('hard-cap', waitedMs, () => local.finish());
    },
    position: () => local.position(place),
    leave: () => local.leave(place),
  });

  /** Check until the job may run. Throws on abort, and on any failure of the line. */
  async function waitTurn(
    line: Line,
    job: string,
    startedAt: number,
    opts: WaitOptions
  ): Promise<HeldSlot> {
    let nextNotice = startedAt;
    for (;;) {
      if (opts.signal?.aborted) throw abortError();
      const settings = options.config();
      const waitedMs = now() - startedAt;
      if (!settings.enabled) {
        line.leave();
        return plainSlot('ran', waitedMs);
      }
      const load = loadSource.fiveMinute();
      const started = line.attempt(settings, load, waitedMs);
      if (started !== null) return started;
      if (waitedMs >= hardCapMs(settings)) {
        const forced = line.force(settings, waitedMs);
        log(
          `[LoadGate] ${jobPhrase(job)} ran after waiting ${Math.round(waitedMs / MS_PER_MINUTE)} min, the hard cap`
        );
        return forced;
      }
      const position = now() >= nextNotice ? line.position() : 0;
      // Not in line this instant (it rejoins on the next check): no place to report.
      if (position > 0) {
        report(opts.onWait, {
          position,
          aheadCount: position - 1,
          load,
          maxLoad: settings.maxLoad,
          waitedMs,
          pastMaxWait: waitedMs >= settings.maxWaitMinutes * MS_PER_MINUTE,
        });
        nextNotice = now() + noticeEveryMs;
      }
      await sleep(pollMs, opts.signal);
    }
  }

  /** Wait in this server's own line, after the shared one failed. Runs the job if this fails too. */
  async function waitHere(job: string, startedAt: number, opts: WaitOptions): Promise<HeldSlot> {
    const place = local.join();
    try {
      return await waitTurn(localLine(place), job, startedAt, opts);
    } catch (error) {
      if (isAbortError(error)) throw error;
      noteFailure('The load gate could not wait; heavy jobs run without waiting', error);
      return plainSlot('gate-error', now() - startedAt);
    } finally {
      local.leave(place);
    }
  }

  async function waitForSlot(request: WaitRequest, opts: WaitOptions = {}): Promise<HeldSlot> {
    if (opts.signal?.aborted) throw abortError();
    const startedAt = now();
    let ticket: Ticket | undefined;
    try {
      if (!options.config().enabled) return plainSlot('ran', 0);
      ticket = openQueue().enqueue({
        job: request.job,
        ...(request.priority === undefined ? {} : { priority: request.priority }),
      });
      // The shared queue works again: a later failure is news again.
      failuresLogged.clear();
      owners.set(ticket.id, {
        job: request.job,
        ...(request.agentName === undefined ? {} : { agentName: request.agentName }),
        ...(request.chatId === undefined ? {} : { chatId: request.chatId }),
        ...(request.chatTitle === undefined ? {} : { chatTitle: request.chatTitle }),
      });
      return await waitTurn(sharedLine(ticket), request.job, startedAt, opts);
    } catch (error) {
      if (ticket !== undefined) leaveQuietly(ticket);
      if (isAbortError(error)) throw error;
      noteFailure(
        "The shared load-gate queue could not be used; heavy jobs wait in this server's own line, one at a time",
        error
      );
      return waitHere(request.job, startedAt, opts);
    }
  }

  /**
   * Take a slot at once for a job already running: past every limit, the way the hard cap does, so
   * it counts as running for everyone behind it. When the shared folder fails, this server's own
   * line counts it instead; it never waits and never throws.
   */
  function occupyNow(job: string, settings: LoadGateSettings | null): HeldSlot {
    if (settings !== null) {
      let ticket: Ticket | undefined;
      try {
        ticket = openQueue().enqueue({ job });
        openQueue().forceAcquire(ticket);
        failuresLogged.clear();
        return heldSlot(ticket, 'ran', 0, settings);
      } catch (error) {
        if (ticket !== undefined) leaveQuietly(ticket);
        noteFailure(
          "The shared load-gate queue could not be used; heavy jobs wait in this server's own line, one at a time",
          error
        );
      }
    }
    local.forceStart(local.join());
    return plainSlot('gate-error', 0, () => local.finish());
  }

  /** The settings and the load when the caller should wait at all; `null` when it should not. */
  const busyNow = (busy: () => boolean): { settings: LoadGateSettings; load: number } | null => {
    try {
      const settings = options.config();
      if (!settings.enabled || !busy()) return null;
      const load = loadSource.fiveMinute();
      return load < settings.maxLoad ? null : { settings, load };
    } catch (error) {
      noteFailure('The load gate could not check the computer; work starts without waiting', error);
      return null;
    }
  };

  /** {@link report}'s twin for a wait with no place in line: a handler's failure is only logged. */
  const reportBusy = (onWait: BusyWaitOptions['onWait'], status: BusyStatus): void => {
    const failed = (): void => log('[LoadGate] A wait progress handler failed');
    try {
      const result = onWait?.(status);
      if (result instanceof Promise) result.catch(failed);
    } catch {
      failed();
    }
  };

  async function waitWhileBusy(busy: () => boolean, opts: BusyWaitOptions = {}): Promise<void> {
    const startedAt = now();
    let nextNotice = startedAt;
    for (;;) {
      const busyFor = busyNow(busy);
      if (busyFor === null) return;
      const { settings, load } = busyFor;
      const waitedMs = now() - startedAt;
      // What waits here is new work a person asked for, not a heavy job: it waits no longer than
      // `maxWaitMinutes`, where a heavy job would only be told it is still waiting.
      if (waitedMs >= settings.maxWaitMinutes * MS_PER_MINUTE) {
        log(
          `[LoadGate] Work started after waiting ${Math.round(waitedMs / MS_PER_MINUTE)} min, the longest it waits`
        );
        return;
      }
      if (opts.signal?.aborted) throw abortError();
      if (now() >= nextNotice) {
        reportBusy(opts.onWait, { load, maxLoad: settings.maxLoad, waitedMs });
        nextNotice = now() + noticeEveryMs;
      }
      await sleep(pollMs, opts.signal);
    }
  }

  /** The settings, and the job's label when `command` is heavy and the gate is on. */
  const heavyJob = (command: string): { settings: LoadGateSettings | null; job: string } | null => {
    let settings: LoadGateSettings | null;
    try {
      settings = options.config();
    } catch {
      // Unreadable settings: classify with the built-in list; the wait or the count fails open.
      settings = null;
    }
    if (settings?.enabled === false) return null;
    const classification = classifyCommand(command, settings?.heavyCommands);
    if (!classification.heavy || classification.reason === undefined) return null;
    return { settings, job: classification.reason };
  };

  // A thread's own heavy calls share its turn, so two in one batch never wait on each other.
  const chatTurns = createChatTurns(waitForSlot, report);

  return {
    waitForSlot,
    async gateIfHeavy(command, request, opts) {
      const heavy = heavyJob(command);
      if (heavy === null) return null;
      // The share key decides who shares a turn and goes no further: never in a ticket or the list.
      const { shareKey, ...owner } = request;
      const job = { ...owner, job: heavy.job };
      if (shareKey === undefined) return waitForSlot(job, opts);
      return chatTurns.join(shareKey, job, opts ?? {});
    },
    occupy(command, request = {}) {
      const heavy = heavyJob(command);
      if (heavy === null) return null;
      const take = (): HeldSlot => occupyNow(heavy.job, heavy.settings);
      if (request.shareKey === undefined) return take();
      return chatTurns.occupy(request.shareKey, take);
    },
    waitWhileBusy,
    waitingJobs() {
      try {
        return openQueue()
          .list()
          .map((ticket) => {
            const owner = owners.get(ticket.id);
            return { ...ticket, ...owner, ownedHere: owner !== undefined };
          });
      } catch {
        return [];
      }
    },
    lineJobs() {
      try {
        return openQueue().jobs();
      } catch {
        return [];
      }
    },
    ...createJobActions(openQueue),
  };
}
