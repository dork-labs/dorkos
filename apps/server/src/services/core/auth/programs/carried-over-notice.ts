/**
 * The owner's notice about programs an upgrade carried over (spec
 * `send-to-an-agent` §8.5, DOR-5313).
 *
 * Every key that existed when programs were added kept `all` reach, so a
 * script that already ran keeps reaching the chats it reached, and runs at the
 * lowest level. The owner is told, by name, until each of those programs is
 * set: the notice is said at boot and whenever a program's reach changes or a
 * program goes, while any is left. One notice lists all that remain. Its
 * dedupe key is the set left, so it is said again at once when the set
 * shrinks, again each week while it stands, and never once none is left. The
 * names are the owner's own, as plain text; `relay: 'never'` keeps it in the
 * app, and no key or key characters ever reach it.
 *
 * @module services/core/auth/programs/carried-over-notice
 */
import { createHash } from 'node:crypto';
import type { Db } from '@dorkos/db';

import type { ProgramCarriedOverPayloads } from '../../../notifications/emitters/program-carried-over.js';
import { carriedOverPrograms } from './program-store.js';

/** The most names the notice carries. */
export const CARRIED_OVER_NAMED = 3;

/**
 * Tell the owner about the programs still carried over, if any.
 *
 * @param db - The server's database.
 * @param say - Raises the notice; the notification service in production.
 * @returns How many programs are still carried over.
 */
export function sayCarriedOverPrograms(
  db: Db,
  say: (payload: ProgramCarriedOverPayloads['program.carried_over']) => void
): number {
  const left = carriedOverPrograms(db);
  if (left.length === 0) return 0;
  const fingerprint = createHash('sha256')
    .update(left.map((program) => program.programId).join('\n'))
    .digest('hex')
    .slice(0, 16);
  say({
    names: left.slice(0, CARRIED_OVER_NAMED).map((program) => program.name),
    total: left.length,
    fingerprint,
  });
  return left.length;
}
