/**
 * The owner's room viewer for server work, or "no viewer for now" while the owner account cannot
 * be read (member checks G8a, spec `member-checks` §8.4; t1m and Security t2d on PR 4).
 *
 * Server work that acts as the owner (the team room, Direct chats, the local space, a chat
 * bridge, a connector event's room) asks here, and nowhere else, for the owner's viewer. While
 * the owner account exists but its read fails (`OwnerAccountUnreadableError`), the owner cannot be
 * named, so the answer is `undefined` and the caller does not act. Today that state throws, at
 * boot too; this is the one place that catches the failed read, by its type. Any other failure,
 * the maker's "not the Owner member" included, still throws: that would be a bug, not a state.
 *
 * - **One line per streak.** The first `undefined` logs one `warn`, with a fixed code and fixed
 *   words and nothing read from the failure. Nothing more is logged until a read works.
 * - **Kept jobs.** Only the jobs named in {@link KEPT_JOBS} may wait, one per name. A kept job
 *   is an argument-free reconcile registered once at wiring ({@link keepOwnerRoomJob}); it runs
 *   once, re-entering this helper fresh, when the next read works (after that caller, never on
 *   its path) or on a 60-second retry timer that is unref'd and armed only while a job waits.
 * - **A request** asks {@link ownerRoomViewerOrRefuse}, which answers one named refusal.
 *
 * Stops in a mirrored room never come here: they act for the connection's stored owner and read
 * no owner account (`mirrorOwnerRoomViewer`).
 *
 * Its state (the streak, the waiting jobs, the timer) lives at module level, so two servers in
 * one process (tests) share it: {@link stopOwnerRoomWait} clears it between them.
 *
 * @module services/rooms/service/owner-room-viewer-or-wait
 */
import { logger } from '../../../lib/logger.js';
import { ownerRoomViewer, type RoomViewer } from '../../core/member-checks/member-gate.js';
import type { AuthorRegistry } from '../author-registry.js';
import { OwnerAccountUnreadableError, resolveOperatorAuthor } from '../operator-author.js';
import { RoomError } from '../room-errors.js';
import { roomAuthorFacts } from './room-author-facts.js';
import { roomWorkSpace } from './room-work-space.js';

/** The named state the one log line and the refusal carry. */
export const OWNER_ACCOUNT_UNREADABLE = 'owner-account-unreadable';

/** The jobs that may wait for the owner account. Closed: a new one is a design question. */
export const KEPT_JOBS = ['ensure-team-room'] as const;

/** One of {@link KEPT_JOBS}. */
export type KeptJobName = (typeof KEPT_JOBS)[number];

/** How long a waiting job waits before it is tried again without a caller. */
export const KEPT_JOB_RETRY_MS = 60_000;

const bodies = new Map<KeptJobName, () => void>();
const waiting = new Set<KeptJobName>();
let streak = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let soon: ReturnType<typeof setImmediate> | undefined;

/**
 * Register what a kept job runs: an argument-free reconcile, once, at wiring. It re-enters
 * {@link ownerRoomViewerOrWait} itself, so a re-run reads the owner fresh.
 *
 * @param name - The job's fixed name.
 * @param run - The reconcile.
 */
export function keepOwnerRoomJob(name: KeptJobName, run: () => void): void {
  bodies.set(name, run);
}

/**
 * The owner's room viewer, or `undefined` while the owner account cannot be read.
 *
 * @param registry - The rooms' author registry.
 * @param job - The kept job this call belongs to, to run again once the account reads.
 * @throws {Error} Any failure but the failed owner read, as the maker throws it.
 */
export function ownerRoomViewerOrWait(
  registry: AuthorRegistry,
  job?: KeptJobName
): RoomViewer | undefined {
  let viewer: RoomViewer;
  try {
    viewer = ownerRoomViewer(roomWorkSpace(), roomAuthorFacts(resolveOperatorAuthor(registry)));
  } catch (err) {
    if (!(err instanceof OwnerAccountUnreadableError)) throw err;
    if (!streak) {
      streak = true;
      logger.warn('[rooms] owner-only room work waits until the owner account can be read', {
        state: OWNER_ACCOUNT_UNREADABLE,
      });
    }
    if (job !== undefined) {
      waiting.add(job);
      timer ??= setTimeout(runWaiting, KEPT_JOB_RETRY_MS).unref();
    }
    return undefined;
  }
  streak = false;
  if (waiting.size > 0) soon ??= setImmediate(runWaiting);
  return viewer;
}

/**
 * The owner's room viewer for a request, or the one named refusal while the owner account
 * cannot be read. Nothing is kept: the person asks again.
 *
 * @param registry - The rooms' author registry.
 * @throws {RoomError} `OWNER_ACCOUNT_UNREADABLE` while the owner account cannot be read.
 */
export function ownerRoomViewerOrRefuse(registry: AuthorRegistry): RoomViewer {
  const viewer = ownerRoomViewerOrWait(registry);
  if (!viewer) throw ownerAccountUnreadableRefusal();
  return viewer;
}

/** The one refusal owner-only room work answers while the owner account cannot be read. */
export function ownerAccountUnreadableRefusal(): RoomError {
  return new RoomError(
    'OWNER_ACCOUNT_UNREADABLE',
    'DorkOS can’t read your account right now. Try again in a moment.'
  );
}

/** Run each waiting job once, off any caller's path; a job that throws is logged and dropped. */
function runWaiting(): void {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  soon = undefined;
  const names = [...waiting];
  waiting.clear();
  for (const name of names) {
    try {
      bodies.get(name)?.();
    } catch (err) {
      logger.warn('[rooms] a room job kept for the owner account failed', {
        job: name,
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
  }
}

/** Stop at shutdown: drop every waiting job and the timer, so nothing runs or holds on. */
export function stopOwnerRoomWait(): void {
  if (timer !== undefined) clearTimeout(timer);
  if (soon !== undefined) clearImmediate(soon);
  timer = undefined;
  soon = undefined;
  waiting.clear();
  streak = false;
}
