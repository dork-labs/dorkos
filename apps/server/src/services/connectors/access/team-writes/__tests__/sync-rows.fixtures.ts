/** Saved answers about where a connection's issues are synced. All ids are made up. */
import type { Db } from '@dorkos/db';
import type { SyncAnswer } from '../sync-answers.js';
import { syncResultStore } from '../sync-results-store.js';

export const CLEAN: SyncAnswer = { state: 'not-synced', list: 'empty' };
export const LATE: SyncAnswer = { state: 'cant-tell', code: 'TIMED_OUT' };

/** One made-up id in Linear's own shape, for each number. */
export const idOf = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;

/** Save one issue's answer, with a pull request linked. */
export function saveIssue(db: Db, connectionId: string, n: number, answer: SyncAnswer): void {
  const [id, teamId] = [idOf(n), idOf(900)];
  const result = { answer, id, teamId, pullRequestLinked: true };
  syncResultStore(db).save(connectionId, { kind: 'issue', id }, result);
}

/** Save `issues` clean issues with a pull request linked, and one clean team. */
export function saveCleanRows(db: Db, connectionId: string, issues: number): void {
  for (let n = 1; n <= issues; n += 1) saveIssue(db, connectionId, n, CLEAN);
  const id = idOf(900);
  const result = { answer: CLEAN, id, teamId: undefined, pullRequestLinked: false };
  syncResultStore(db).save(connectionId, { kind: 'team', id }, result);
}
