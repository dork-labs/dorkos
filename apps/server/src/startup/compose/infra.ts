/**
 * Infrastructure startup steps (spec `computer-side-starts-alone` §7.1, I6):
 * what both sides stand on, composed by `index.ts` `start()` and by
 * `harness-boot.ts` instead of each keeping its own copy.
 *
 * @module startup/compose/infra
 */
import path from 'node:path';
import fs from 'node:fs/promises';
import { initConfigManager, ConfigBootError } from '../../services/core/config-manager.js';
import { logger } from '../../lib/logger.js';
import { acquireInstanceLock, isInstanceLockEnabled } from '../../lib/instance-lock.js';
import { SERVER_VERSION } from '../../lib/version.js';
import {
  PREDECESSOR_EXIT_WAIT_MS,
  reapOrphanedWarmProcesses,
} from '../../services/runtimes/claude-code/sessions/warm-process-ledger.js';
import { sharedBackgroundWorkLedger } from '../../services/runtimes/claude-code/messaging/background-work-ledger.js';

/** How {@link openSettings} meets a settings file DorkOS cannot use. */
export interface OpenSettingsOptions {
  /**
   * `exit`: say why on stderr and stop the process (the full server). `throw`:
   * let the error reach the caller (the eval harness, which reports it itself).
   */
  onBadSettings: 'exit' | 'throw';
}

/**
 * Open the settings store for `dorkHome`. Every other step reads settings, so
 * this runs before any of them.
 *
 * @param dorkHome - The data directory the settings file lives in.
 * @param options - See {@link OpenSettingsOptions}.
 */
export function openSettings(dorkHome: string, options: OpenSettingsOptions): void {
  try {
    initConfigManager(dorkHome);
  } catch (error) {
    if (options.onBadSettings === 'throw' || !(error instanceof ConfigBootError)) throw error;
    // The settings file is intact and DorkOS cannot use it, so stopping is the
    // honest outcome: booting on defaults would quietly run with someone else's
    // security posture. Same stderr reasoning as the instance lock: an
    // operator starting from a terminal has to see this.
    logger.error(error.message);
    console.error(`\n${error.message}\n`);
    process.exit(1);
  }
}

/** How {@link claimDataHome} meets a data directory another DorkOS holds. */
export interface ClaimDataHomeOptions {
  /** The port this process will listen on, recorded in the lock for the message. */
  port: number;
  /**
   * `exit`: say why on stderr and stop the process (both entries when run).
   * `throw`: throw {@link DataHomeTakenError} (a test that boots in-process).
   */
  onTaken: 'exit' | 'throw';
}

/** Another DorkOS already holds the data directory (the instance lock refused). */
export class DataHomeTakenError extends Error {
  /**
   * Carry the lock's own message, which names the holder and the fix.
   *
   * @param reason - Why the lock refused.
   */
  constructor(reason: string) {
    super(reason);
    this.name = 'DataHomeTakenError';
  }
}

/** What {@link claimDataHome} hands back. */
export interface ClaimedDataHome {
  /** Let the data directory go; shutdown calls it last. */
  release: () => void;
  /** The chats whose agent process still held background work when the last run ended. */
  backgroundWorkCutShort: ReturnType<ReturnType<typeof sharedBackgroundWorkLedger>['readLeftover']>;
}

/**
 * Claim the data directory for this process, then clear what the last run left
 * in it: the shell-check folder made safe, leftover warm agent processes ended,
 * and the background work they were holding read (spec
 * `computer-side-starts-alone` §7.1, §7.3). The full server and the computer
 * entry both run it, so they share one lock and one never starts on a data
 * directory the other holds (E4).
 *
 * @param dorkHome - The data directory, already resolved, with the logger started.
 * @param options - See {@link ClaimDataHomeOptions}.
 */
export async function claimDataHome(
  dorkHome: string,
  options: ClaimDataHomeOptions
): Promise<ClaimedDataHome> {
  // One server per data directory (DOR-532). Claimed before the database
  // opens and before any reconciler starts, because a second instance sharing
  // this directory would corrupt both. The port check further down catches only
  // the case where both listen on the same port; this catches the rest.
  const lock = acquireInstanceLock({ dorkHome, port: options.port, version: SERVER_VERSION });
  if (!lock.acquired) {
    if (options.onTaken === 'throw') throw new DataHomeTakenError(lock.reason);
    logger.error(lock.reason);
    // Also to stderr: an operator starting from a terminal must see this even
    // when the logger only writes to the log file.
    console.error(`\n${lock.reason}\n`);
    process.exit(1);
  }
  await secureShellGuardFolder(dorkHome);

  // End the warm agent processes a previous run of THIS data directory left
  // behind (DOR-1310). Deliberately here: after the instance lock, so no live
  // server's processes are in scope, and long before any session can be warmed,
  // so the sweep never races a process this run just spawned. Never fatal — a
  // boot must not fail over a cleanup. Holding the lock means a ledger owner
  // still alive is the server this one replaces, finishing its exit, so the
  // sweep waits for it rather than leaving its processes running (DOR-3049).
  await reapOrphanedWarmProcesses({
    ownerExitWaitMs: isInstanceLockEnabled() ? PREDECESSOR_EXIT_WAIT_MS : 0,
  }).catch((error: unknown) => {
    logger.warn('[DorkOS] could not sweep leftover agent processes', {
      error: error instanceof Error ? error.message : String(error),
    });
  });

  // The chats whose agent process was still holding background work when the
  // previous run ended — a graceful restart or a hard kill — each owed a turn
  // (DOR-2065). Read HERE, beside the sweep that just ended those processes and
  // before anything can warm a new one, so a record this run writes is never
  // mistaken for one. Not cleared: each record is removed only once its chat is
  // settled, so a boot that dies midway wakes the rest next time. The wakes go
  // out once the server is listening. A file another data directory wrote (a
  // copy of this one) wakes nothing (DOR-3071).
  const backgroundWorkCutShort = sharedBackgroundWorkLedger().readLeftover();
  return { release: lock.release, backgroundWorkCutShort };
}

/**
 * Packaged builds need this protected target too, before any runtime launches.
 * Never trust an existing link or another user's folder for executable guard state.
 */
async function secureShellGuardFolder(dorkHome: string): Promise<void> {
  const shellGuardDir = path.join(dorkHome, 'cache', 'shell-guard');
  try {
    await fs.mkdir(shellGuardDir, { recursive: true, mode: 0o700 });
    const stat = await fs.lstat(shellGuardDir);
    if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid()))
      throw new Error('Expected a real directory owned by the server user.');
    const expected = path.join(await fs.realpath(dorkHome), 'cache', 'shell-guard');
    if ((await fs.realpath(shellGuardDir)) !== expected)
      throw new Error(
        'Expected shell-check folder inside the data directory, without linked parents.'
      );
    if (process.platform !== 'win32' && (stat.mode & 0o7777) !== 0o700) {
      await fs.chmod(shellGuardDir, 0o700);
      const tightened = await fs.lstat(shellGuardDir);
      if (
        !tightened.isDirectory() ||
        tightened.uid !== stat.uid ||
        (tightened.mode & 0o7777) !== 0o700
      )
        throw new Error('Expected directory permissions 0700.');
    }
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`Could not secure shell-check folder: ${shellGuardDir}: ${reason}`, { cause });
  }
}
