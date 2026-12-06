/** Private reservations end at settlement. Receipt tombstones never hide existing work. */
import { and, chunked, inArray, preparedChatStarts, SQL_IN_CHUNK, type Db } from '@dorkos/db';

/** Look up only active reservations, without reading a launch plan or its credentials. */
export function reservedChats(db: Pick<Db, 'select'>, ids: readonly string[]) {
  const { sessionId, state, attemptId, ownerAgentPath } = preparedChatStarts;
  const reserved = new Map<string, { attemptId: string | null; ownerAgentPath: string }>();
  for (const group of chunked(ids, SQL_IN_CHUNK)) {
    const rows = db
      .select({ sessionId, attemptId, ownerAgentPath })
      .from(preparedChatStarts)
      .where(and(inArray(sessionId, [...group]), inArray(state, ['prepared', 'releasing'])))
      .all();
    for (const row of rows) reserved.set(row.sessionId, row);
  }
  return reserved;
}
