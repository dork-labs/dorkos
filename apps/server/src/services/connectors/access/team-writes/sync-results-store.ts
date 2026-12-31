/**
 * What Linear answered about where issues are synced, saved per connection in the connector database
 * (`connector_sync_results`): one row per issue, and one per team for its newest issues together.
 *
 * A row goes under Linear's own id. Until that is known, an issue's short name or a team's key holds
 * the row instead, so a check that never got an answer still shows. The first answer that names
 * Linear's own id moves it there, in one transaction, with its attempts.
 *
 * Two rules hold for every row, whoever writes it: `synced` never changes again, and `not-synced`
 * never becomes "can't tell". Moving a row to Linear's own id keeps both. A failed read or write is
 * thrown to the caller.
 *
 * @module services/connectors/access/team-writes/sync-results-store
 */
import {
  and,
  asc,
  connectorSyncResults,
  eq,
  isNull,
  lt,
  ne,
  or,
  sql,
  type ConnectorSyncResultRow,
  type Db,
} from '@dorkos/db';
import { savedIdOf } from './call-subjects.js';
import {
  linearIdOf,
  unknownSyncResult,
  type SyncAnswer,
  type SyncResult,
  type SyncSubject,
} from './sync-answers.js';

/** The saved results of every connection. */
export interface SyncResultStore {
  /**
   * Put a row in place for something about to be checked, as "can't tell" with the code `PENDING`.
   * A row that is already there stays as it is.
   *
   * @returns Whether it could be saved: `false` when `subject.id` is neither Linear's own id nor
   * shaped like an issue's short name or a team's key.
   */
  pending(connectionId: string, subject: SyncSubject): boolean;
  /**
   * Save an answer, within the two rules above, under Linear's own id when it is known. A row held
   * by the short name or key asked about is moved there.
   *
   * @returns Whether it could be saved: `false` when `subject.id` is neither Linear's own id nor
   * shaped like an issue's short name or a team's key.
   */
  save(connectionId: string, subject: SyncSubject, result: SyncResult): boolean;
  /** One subject's row, under the id it is asked by. */
  find(connectionId: string, subject: SyncSubject): ConnectorSyncResultRow | undefined;
  /**
   * The rows of one connection that still can't tell, the longest-waiting first.
   *
   * @param before - Only rows last asked about before this ISO time, or never.
   * @param limit - At most this many.
   */
  unanswered(connectionId: string, before: string, limit: number): ConnectorSyncResultRow[];
  /** Every row of one connection. */
  read(connectionId: string): ConnectorSyncResultRow[];
}

/** What a row says beside its state. */
function detailOf(answer: SyncAnswer): string {
  if (answer.state === 'not-synced') return answer.list;
  return answer.state === 'synced' ? answer.service : answer.code;
}

/** Whether a saved state stays when a later answer says another. */
function outranks(saved: SyncAnswer['state'], later: SyncAnswer['state']): boolean {
  return saved === 'synced' || (saved === 'not-synced' && later === 'cant-tell');
}

/**
 * Bind the saved results to the connector database.
 *
 * @param db - The connector database.
 */
export function syncResultStore(db: Db): SyncResultStore {
  const table = connectorSyncResults;

  const at = (connectionId: string, kind: SyncSubject['kind'], id: string) =>
    and(eq(table.connectionId, connectionId), eq(table.kind, kind), eq(table.subjectId, id));

  /** The columns a result fills. */
  const columnsOf = ({ answer, pullRequestLinked, teamId }: SyncResult) => ({
    state: answer.state,
    detail: detailOf(answer),
    pullRequestLinked,
    teamId: teamId ?? null,
  });

  return {
    pending(connectionId, subject) {
      const { kind } = subject;
      const subjectId = savedIdOf(kind, subject.id);
      if (!subjectId) return false;
      const waiting = columnsOf(unknownSyncResult('PENDING'));
      db.insert(table)
        .values({ connectionId, kind, subjectId, ...waiting, attempts: 0, checkedAt: null })
        .onConflictDoNothing()
        .run();
      return true;
    },
    save(connectionId, subject, result) {
      const { kind } = subject;
      const asked = savedIdOf(kind, subject.id);
      if (!asked) return false;
      const subjectId = linearIdOf(asked) ?? result.id ?? asked;
      const checkedAt = new Date().toISOString();
      db.transaction((tx) => {
        // The row the short name or key held until now, when this answer names Linear's own id.
        const held =
          subjectId === asked
            ? undefined
            : tx
                .select()
                .from(table)
                .where(at(connectionId, kind, asked))
                .get();
        const answered = columnsOf(result);
        const row = {
          ...answered,
          ...(held && outranks(held.state, answered.state)
            ? {
                state: held.state,
                detail: held.detail,
                pullRequestLinked: held.pullRequestLinked,
              }
            : {}),
          teamId: answered.teamId ?? held?.teamId ?? null,
          attempts: (held?.attempts ?? 0) + 1,
          checkedAt,
        };
        tx.insert(table)
          .values({ connectionId, kind, subjectId, ...row })
          .onConflictDoUpdate({
            target: [table.connectionId, table.kind, table.subjectId],
            set: {
              ...row,
              // An answer that doesn't name the team leaves the one already known.
              teamId: sql`coalesce(${row.teamId}, ${table.teamId})`,
              attempts: sql`${table.attempts} + ${row.attempts}`,
            },
            // In the statement itself, so two answers landing together can't get around it.
            setWhere: and(
              ne(table.state, 'synced'),
              row.state === 'cant-tell' ? ne(table.state, 'not-synced') : undefined
            ),
          })
          .run();
        if (held)
          tx.delete(table)
            .where(at(connectionId, kind, asked))
            .run();
      });
      return true;
    },
    find(connectionId, { kind, id }) {
      const subjectId = savedIdOf(kind, id);
      if (!subjectId) return undefined;
      return db
        .select()
        .from(table)
        .where(at(connectionId, kind, subjectId))
        .get();
    },
    unanswered: (connectionId, before, limit) =>
      db
        .select()
        .from(table)
        .where(
          and(
            eq(table.connectionId, connectionId),
            eq(table.state, 'cant-tell'),
            or(isNull(table.checkedAt), lt(table.checkedAt, before))
          )
        )
        // The never-asked ones come first: SQLite sorts null before any time.
        .orderBy(asc(table.checkedAt))
        .limit(limit)
        .all(),
    read: (connectionId) =>
      db.select().from(table).where(eq(table.connectionId, connectionId)).all(),
  };
}
