/**
 * What each program holds open, by its key's id: the same bookkeeping a
 * sign-in has (`../sessions/live-connections.ts`), for API keys.
 *
 * {@link settleProgramConnections} compares what is registered with the key
 * store and closes what no longer matches: a key that is gone, turned off or
 * expired, or one whose reach is narrower than when it connected. A key whose
 * level was lowered loses the terminals it opened, and only those. It runs
 * after every change this process makes to a key, and on a timer
 * ({@link startProgramConnectionSweep}) for a key that expires, changes in
 * another process, or changes between a request's check and its registration.
 *
 * In memory: a restart closes every stream anyway.
 *
 * @module services/core/auth/programs/live-program-connections
 */
import type { Db } from '@dorkos/db';
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { isNoLooserThan } from '@dorkos/shared/permission-semantics';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { logger } from '../../../../lib/logger.js';
import { LOWEST_LEVEL } from '../../../../lib/program-reach/program-reach.js';
import {
  LiveHolds,
  type LiveCloseReason,
  type LiveConnectionKind,
  type LiveHold,
} from '../sessions/live-holds.js';
import { LIVE_CONNECTION_SWEEP_MS, registerLiveConnection } from '../sessions/live-connections.js';
import type { RequestUser } from '../session-gate.js';
import { liveProgramSettings } from './program-store.js';

/**
 * Most live things one key may hold open; the oldest stream closes past it.
 * More than a sign-in's, since several programs can share one key.
 */
const MAX_LIVE_PER_PROGRAM = 512;

/** One live thing a program holds open. */
interface ProgramHold extends LiveHold {
  /** Whether the key reached all chats when it connected. */
  readonly reachedAll: boolean;
  /** The key's level when it connected. */
  readonly levelThen: TurnPermissionLevel;
}

const holds = new LiveHolds<ProgramHold>(MAX_LIVE_PER_PROGRAM);

/**
 * Register one live thing with the credential that opened it: a sign-in or a
 * program's key. A caller neither one names registers nothing.
 *
 * @param user - The identity the gate proved, if any.
 * @param close - Ends it. Called at most once.
 * @param kind - What it is; a stream by default.
 * @returns Unregister, for when it ends by itself. Safe to call twice.
 */
export function registerWithCredential(
  user: RequestUser | undefined,
  close: (reason: LiveCloseReason) => void,
  kind: LiveConnectionKind = 'stream'
): () => void {
  if (user?.credential === 'cookie' && user.sessionId) {
    return registerLiveConnection(user.sessionId, user.userId, () => close('ended'), kind);
  }
  if (user?.credential === 'api-key' && user.credentialId) {
    const reachedAll = user.reachedAll === true;
    const levelThen = user.levelThen ?? PROGRAM_LEVELS['Full autonomy'];
    const hold = { userId: user.userId, kind, close, reachedAll, levelThen };
    return holds.register(user.credentialId, hold);
  }
  return () => {};
}

/**
 * Close everything one program holds open.
 *
 * @param keyId - The key's record id.
 * @param reason - `ended` for a key that no longer works, `changed` for one
 *   that does, so its client connects again under what it may do now.
 * @returns How many were closed.
 */
export function closeForProgram(keyId: string, reason: LiveCloseReason): number {
  return holds.closeAll(keyId, reason);
}

/**
 * Close the terminals one program opened at a higher level than it has now.
 * Its other connections stay open: each call on them is checked by level.
 *
 * @param keyId - The key's record id.
 * @param level - Its level now, or null for the lowest.
 * @returns How many were closed.
 */
export function closeTerminalsAbove(keyId: string, level: TurnPermissionLevel | null): number {
  const now = level ?? LOWEST_LEVEL;
  const above = (hold: ProgramHold) =>
    hold.kind === 'terminal' && !isNoLooserThan(now, hold.levelThen);
  return holds.closeWhere(keyId, above, 'changed');
}

/** Close everything every program holds open: all keys ended at once. */
export function closeForEveryProgram(): void {
  for (const id of holds.ids()) closeForProgram(id, 'ended');
}

/**
 * Close what no longer matches the key store. A store that cannot answer
 * closes nothing.
 *
 * @param db - The server's database.
 * @returns How many programs had something closed.
 */
export function settleProgramConnections(db: Db): number {
  const ids = holds.ids();
  if (ids.length === 0) return 0;
  let settings: ReturnType<typeof liveProgramSettings>;
  try {
    settings = liveProgramSettings(db, ids);
  } catch (error) {
    logger.warn('[Auth] Could not check which programs are still live', {
      error: error instanceof Error ? error.message : String(error),
    });
    return 0;
  }
  let settled = 0;
  for (const id of ids) {
    const now = settings.get(id);
    if (now === undefined) {
      closeForProgram(id, 'ended');
    } else if (now.reach === 'own' && holds.some(id, (hold) => hold.reachedAll)) {
      closeForProgram(id, 'changed');
    } else if (closeTerminalsAbove(id, now.level) === 0) {
      continue;
    }
    settled += 1;
  }
  return settled;
}

/**
 * Run {@link settleProgramConnections} on a timer that never holds the process
 * open, as often as the sign-ins' sweep.
 *
 * @param db - The server's database.
 * @returns Stop.
 */
export function startProgramConnectionSweep(db: Db): () => void {
  const timer = setInterval(() => void settleProgramConnections(db), LIVE_CONNECTION_SWEEP_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}
