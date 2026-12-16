/**
 * Look again for a project's own plugins during and after every OpenCode turn,
 * and restart the shared sidecar when one has appeared (DOR-4412, DOR-5258).
 *
 * The guard in `project-plugin-guard.ts` asks before a turn is sent, but a
 * turn can change its folder (a `git clone` or `git pull`), and OpenCode reads a
 * folder's plugins on its own schedule. So DorkOS asks again about the folders
 * the turn used (its `cwd` and the session's stored folder) twice more: when
 * the turn's first event arrives, by which time OpenCode has opened the folder,
 * and once the turn ends. When either has plugins, the one sidecar every
 * OpenCode chat shares is restarted before any further turn in any chat, and
 * the Activity feed says so. A restart at the first event also ends that turn.
 *
 * **Restart, not dispose.** Disposing a folder's instance cannot undo a plugin
 * that already loaded: what its code set up belongs to the process, not the
 * folder. Only a new process is clean.
 *
 * **No turn starts on the old process.** A turn waits here while a restart
 * runs, and one that was already setting up when it began is stopped before it
 * sends ({@link PluginTurnPass.beforeSend}). Turns still running on the old
 * process end with it. A restart that fails holds every turn: the next one
 * tries it again and is refused if it fails again.
 *
 * Fails closed like the guard: a folder that cannot be read counts as having
 * plugins. Names only: the Activity line carries the folder, never a file's
 * content.
 *
 * @module services/runtimes/opencode/messaging/project-plugin-recheck
 */
import path from 'node:path';
import type { OpenCodeClientProvider } from '../sessions/session-mapper.js';
import type { StreamEvent } from '@dorkos/shared/types';
import type { ActivityService } from '../../../record/activity/activity-service.js';
import type { NoticeWarn } from '../../../core/record-producer/record-producer.js';
import { computerProjectConfigLines } from '../../project-config-report.js';
import { logger, logError } from '../../../../lib/logger.js';
import {
  assertNoProjectPlugins,
  projectHasPlugins,
  projectPluginRefusal,
} from './project-plugin-guard.js';

/**
 * One Activity line: OpenCode restarted because a folder gained plugins.
 *
 * @internal Exported for testing.
 */
export interface PluginRestartActivityEntry {
  /** The first folder found with plugins. */
  folder: string;
  /** The sentence. */
  summary: string;
  /** Every folder the turn used that has plugins now. */
  folders: string[];
  /** The chat whose turn found them, when known: another computer's line names its run (W14). */
  chatId?: string;
}

type PluginRestartActivityPort = (entry: PluginRestartActivityEntry) => void;

let activityPort: PluginRestartActivityPort | undefined;

/**
 * Hand the recheck the Activity writer.
 *
 * @param next - The writer, or `undefined` to stop writing (tests).
 */
export function setPluginRestartActivity(next: PluginRestartActivityPort | undefined): void {
  activityPort = next;
}

/**
 * Build the writer that records a plugin restart in the Activity feed.
 *
 * @param activityService - The Activity feed writer.
 */
export function createPluginRestartActivityWriter(
  activityService: ActivityService
): PluginRestartActivityPort {
  return (entry) => {
    void activityService.emit({
      actorType: 'system',
      actorLabel: 'DorkOS',
      category: 'system',
      eventType: 'opencode_project_plugins.restarted',
      resourceType: 'folder',
      resourceId: entry.folder,
      summary: entry.summary,
      metadata: { folders: entry.folders },
    });
  };
}

/**
 * The computer's half of this slot (spec `space-computer-contract` §5.7): each restart's line
 * as a record on its chat's live run, for its home to write (`project-config-report.ts`).
 *
 * @param warn - Where a line that cannot be sent is said.
 * @public Staged for W20 (DOR-5292): the computer's entry installs it in this slot.
 */
export function createPluginRestartHomeWriter(warn: NoticeWarn): PluginRestartActivityPort {
  const send = computerProjectConfigLines('opencode_project_plugins.restarted', warn);
  return ({ chatId, folder, folders }) =>
    send({ folder, files: folders, ...(chatId !== undefined ? { chatId } : {}) });
}

/** What a turn may do, decided when it starts. */
export interface PluginTurnPass {
  /** The chat's refusal when the turn's folder has plugins; `undefined` lets it run. */
  refusal: StreamEvent | undefined;
  /**
   * Ask again once the session's stored folder is known, before anything is
   * sent (Security M2, #3764).
   *
   * @param directory - The session's folder as OpenCode stored it.
   * @throws {ProjectPluginsRefusedError} When it or the turn's folder has plugins.
   */
  assertNoPlugins(directory: string): void;
  /**
   * Call right before the turn is triggered. Throws when the sidecar was
   * restarted after this turn started, so a turn holding the old process's
   * client never sends on it. The callback it returns arms the in-turn checks
   * as the request goes out (a prompt's, or compaction's right before
   * `summarize`): arming at the send, not before it, keeps an event from the
   * turn's own setup calls from using up the first-event check before the
   * folder is opened. Once armed, the folders are checked at the first event
   * ({@link PluginTurnPass.atEvent}), when the request resolves
   * ({@link PluginTurnPass.sent}), and after {@link ARMED_CHECK_MS} whether or
   * not any event came. The first check that finds plugins restarts the
   * sidecar and ends the turn through `stop`; the rest do nothing.
   *
   * @param stop - Ends the turn with the given error.
   * @param onSend - What the trigger already does as its request goes out.
   * @returns `onSend`, preceded by arming the in-turn checks.
   */
  beforeSend(stop: (err: Error) => void, onSend: () => void): () => void;
  /**
   * Wait for the turn's request, then check its folders once more: an event
   * can arrive after arming but before OpenCode has loaded the folder. When an
   * in-turn check already restarted the sidecar, the request may fail as the
   * process dies; that failure is swallowed, since the turn ends with
   * {@link PLUGIN_RESTART_MESSAGE}.
   *
   * @param request - The trigger's promise.
   * @returns The accepted trigger's result, or nothing on a restart failure.
   * @throws The request's own failure when no in-turn restart caused it.
   */
  sent<T>(request: Promise<T>): Promise<T | undefined>;
  /**
   * Call on each of the turn's events. The first one after arming checks the
   * turn's folders.
   *
   * @param directory - The session's folder as OpenCode stored it.
   * @returns Whether the turn was stopped, so the event should be dropped.
   */
  atEvent(directory: string): boolean;
  /**
   * Call once the turn ends: check its folders again, unless an in-turn check
   * already restarted the sidecar for them.
   *
   * @param directory - The session's folder as OpenCode stored it.
   */
  afterTurn(directory: string): void;
}

/**
 * Restart the sidecar for a folder that gained plugins: its whole process
 * group, SIGKILL at once, with no grace window a loaded plugin could use.
 *
 * @param provider - The sidecar client source.
 */
export function killNow(provider: OpenCodeClientProvider): Promise<void> | undefined {
  return provider.recycle?.({ immediate: true });
}

/**
 * How long after a turn's request goes out its folders are checked even if no event came.
 *
 * @internal Exported for testing.
 */
export const ARMED_CHECK_MS = 1_500;

/**
 * Said when a turn was setting up, or running, as OpenCode restarted.
 *
 * @internal Exported for testing.
 */
export const PLUGIN_RESTART_MESSAGE = 'OpenCode restarted. Send your message again.';

/**
 * Said when OpenCode needed a restart and it did not finish.
 *
 * @internal Exported for testing.
 */
export const PLUGIN_RESTART_FAILED_MESSAGE = 'OpenCode couldn’t restart. Try again in a moment.';

/**
 * The in-turn and post-turn plugin checks and the restart they can start,
 * one per runtime.
 */
export class ProjectPluginRecheck {
  private restarting: Promise<void> | undefined;
  private failed = false;
  /** Counts restarts begun; a turn compares the one it started under. */
  private generation = 0;

  /**
   * Build the recheck for one runtime.
   *
   * @param restart - Stops the sidecar so the next use starts a fresh one.
   *   `undefined` means the provider cannot restart, which counts as a failure.
   */
  constructor(private readonly restart: () => Promise<void> | undefined) {}

  /**
   * Wait out any restart, then decide whether a turn in `cwd` may run.
   *
   * @param cwd - The turn's folder.
   * @param chatId - The turn's chat, named by the Activity line's record on another computer.
   * @throws {Error} When a needed restart failed twice.
   */
  async admit(cwd: string, chatId?: string): Promise<PluginTurnPass> {
    if (this.failed) this.begin();
    while (this.restarting) await this.restarting;
    if (this.failed) throw new Error(PLUGIN_RESTART_FAILED_MESSAGE);
    const generation = this.generation;
    let armed = false;
    let checked = false;
    let restartedEarly = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop: (err: Error) => void = () => {};
    // The session's stored folder, once the turn has read it.
    let turnDir: string | undefined;
    const check = (): boolean => {
      if (restartedEarly) return true;
      restartedEarly = this.restartFor(turnDir === undefined ? [cwd] : [cwd, turnDir], chatId);
      if (restartedEarly) stop(new Error(PLUGIN_RESTART_MESSAGE));
      return restartedEarly;
    };
    return {
      refusal: projectPluginRefusal(cwd),
      assertNoPlugins: (directory) => {
        turnDir = directory;
        assertNoProjectPlugins(cwd, directory);
      },
      beforeSend: (onStop, onSend) => {
        if (this.generation !== generation) throw new Error(PLUGIN_RESTART_MESSAGE);
        stop = onStop;
        return () => {
          armed = true;
          // A turn with no event yet is still checked, about a second in.
          timer = setTimeout(check, ARMED_CHECK_MS);
          timer.unref?.();
          onSend();
        };
      },
      sent: async (request) => {
        let result;
        try {
          result = await request;
        } catch (err) {
          // An in-turn restart can cut the request off; the turn already ends
          // with the restart message, so that failure is the restart's.
          if (restartedEarly) return;
          throw err;
        }
        if (armed) check();
        return result;
      },
      atEvent: (directory) => {
        if (!armed || checked) return false;
        checked = true;
        turnDir = directory;
        return check();
      },
      afterTurn: (directory) => {
        clearTimeout(timer);
        if (!restartedEarly) this.restartFor([cwd, directory], chatId);
      },
    };
  }

  /**
   * Check `dirs`. When one has plugins now, start the restart at once
   * (synchronously, so no other turn can slip in first) and record it. A
   * restart already running covers this turn too: the turn ran on the process
   * it is stopping.
   *
   * @param dirs - The turn's `cwd` and the session's stored folder.
   * @param chatId - The turn's chat, when known.
   * @returns Whether any of them has plugins.
   */
  private restartFor(dirs: string[], chatId?: string): boolean {
    const folders = [...new Set(dirs)].filter((dir) => projectHasPlugins(dir));
    if (folders.length === 0) return false;
    const folder = folders[0]!;
    logger.warn('[OpenCode] a folder gained its own plugins during a turn; restarting', {
      folders,
    });
    if (this.restarting) return true;
    this.begin();
    activityPort?.({
      folder,
      summary: `OpenCode restarted because ${path.basename(folder)} gained its own plugins.`,
      folders,
      ...(chatId !== undefined ? { chatId } : {}),
    });
    return true;
  }

  /**
   * Start a restart. `restart()` is called before this returns, so the old
   * process stops being handed out at once.
   */
  private begin(): void {
    if (this.restarting) return;
    this.generation += 1;
    this.failed = false;
    let done: Promise<void> | undefined;
    try {
      done = this.restart();
    } catch (err) {
      done = Promise.reject(err);
    }
    const run: Promise<void> = (done ?? Promise.reject(new Error('this provider cannot restart')))
      .then(
        () => undefined,
        (err: unknown) => {
          this.failed = true;
          logger.error('[OpenCode] restart after a folder gained plugins failed', logError(err));
        }
      )
      .finally(() => {
        if (this.restarting === run) this.restarting = undefined;
      });
    this.restarting = run;
  }
}
