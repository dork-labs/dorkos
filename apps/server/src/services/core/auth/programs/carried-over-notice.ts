/**
 * The owner's notice about programs carried over from before programs existed
 * (spec `send-to-an-agent` §8.5, DOR-5313).
 *
 * Every key that existed when programs were added kept `all` reach, so a
 * script that already ran keeps reaching the chats it reached, at the lowest
 * level. The owner is told, by name, until each one's reach is set: one
 * standing notice, raised while any is left and closed once none is. It is
 * looked at again at boot and after every change to a program, and it is
 * never raised twice: an open one, from this run or an earlier one, stands
 * until it closes.
 *
 * The notification service is handed in (`startup/programs.ts`), so this
 * module reads no other domain.
 *
 * @module services/core/auth/programs/carried-over-notice
 */
import type { Db } from '@dorkos/db';

import { carriedOverPrograms } from './program-store.js';

/** The most names a notice about programs carries. */
const PROGRAMS_NAMED = 3;

/**
 * The programs a notice is about, as it carries them: the first few names, and
 * how many there are in all.
 *
 * @param programs - The programs, in the order to name them.
 */
export function namesOf(programs: readonly { name: string }[]): { names: string[]; total: number } {
  return {
    names: programs.slice(0, PROGRAMS_NAMED).map((program) => program.name),
    total: programs.length,
  };
}

/**
 * What the notice carries: when it began, the names left, and when it closed.
 *
 * @internal Exported for testing.
 */
export interface ProgramsNotice {
  /** When this episode began. */
  since: string;
  /** The first few programs left, by the owner's names. */
  names: string[];
  /** How many were left when it was raised. */
  total: number;
  /** When the last one was set: only on the closing row. */
  clearedAt?: string;
}

/** How a standing notice about programs reaches the Inbox: the notification service, at boot. */
export interface ProgramsNoticePort {
  /** Raise the open notice. */
  raise(notice: ProgramsNotice): void;
  /** Close it, with the episode it closes. */
  resolve(notice: ProgramsNotice): void;
  /** When the open notice began, or `undefined` when none is open. */
  openSince(): string | undefined;
}

/**
 * Raise a standing notice about programs if any is left and none is open, or
 * close the open one once none is left.
 *
 * @param left - The programs still to set, in the order to name them.
 * @param port - The notification service's half.
 * @param now - The clock; the real one by default.
 * @returns What it did.
 */
export function syncStandingNotice(
  left: readonly { name: string }[],
  port: ProgramsNoticePort,
  now: () => Date = () => new Date()
): 'raised' | 'resolved' | 'unchanged' {
  const open = port.openSince();
  if (left.length > 0 && open === undefined) {
    port.raise({ since: now().toISOString(), ...namesOf(left) });
    return 'raised';
  }
  if (left.length === 0 && open !== undefined) {
    port.resolve({ since: open, names: [], total: 0, clearedAt: now().toISOString() });
    return 'resolved';
  }
  return 'unchanged';
}

/**
 * Look at the carried-over notice: {@link syncStandingNotice} over the programs
 * whose reach is still the one an upgrade kept.
 *
 * @param db - The server's database.
 * @param ownerId - The install owner's account id; with none, no program is the owner's.
 * @param port - The notification service's half.
 * @param now - The clock; the real one by default.
 * @returns What it did.
 */
export function syncCarriedOverNotice(
  db: Db,
  ownerId: string | undefined,
  port: ProgramsNoticePort,
  now?: () => Date
): 'raised' | 'resolved' | 'unchanged' {
  return syncStandingNotice(
    ownerId === undefined ? [] : carriedOverPrograms(db, ownerId),
    port,
    now
  );
}
