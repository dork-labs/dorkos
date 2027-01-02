/**
 * A chat's own connected-app choices go along when the chat continues in a new one: each app's
 * switch, and the actions the owner picked for that chat alone.
 *
 * Called in the transaction that writes the new chat's row, so the new chat never exists without
 * them: the computer's writes reach it through `chatBirthSources()`, a recovered seat's directly.
 * Nothing is added: a grant the owner took back stays behind.
 *
 * @module services/rooms/reseat/carried-connections
 */
import { randomUUID } from 'node:crypto';
import {
  and,
  connectionOperationGrants,
  eq,
  inArray,
  isNull,
  sessionConnectionOverrides,
  type Db,
  type DbTransaction,
} from '@dorkos/db';

type Switch = typeof sessionConnectionOverrides.$inferSelect;

/** How much a switch holds back; the strictest wins where one chat has two ids. */
const strictness = (row: Switch) =>
  (row.state === 'detached' ? 2 : 0) + (row.needsReconciliation ? 1 : 0);

/**
 * Give a continuing chat the old chat's app switches and the grants picked for it.
 *
 * @param tx - The transaction that writes the new chat's row.
 * @param fromIds - Every id the chat being continued is known by (`everyIdOf`).
 * @param to - The new chat.
 */
export function carryConnectionChoices(
  tx: Db | DbTransaction,
  fromIds: string[],
  to: string
): void {
  const switches = tx
    .select()
    .from(sessionConnectionOverrides)
    .where(inArray(sessionConnectionOverrides.sessionId, fromIds))
    .all()
    .sort((a, b) => strictness(b) - strictness(a));
  for (const row of switches) {
    tx.insert(sessionConnectionOverrides)
      .values({ ...row, sessionId: to })
      .onConflictDoNothing()
      .run();
  }
  const picked = tx
    .select()
    .from(connectionOperationGrants)
    .where(
      and(
        eq(connectionOperationGrants.subjectType, 'session'),
        inArray(connectionOperationGrants.subjectId, fromIds),
        isNull(connectionOperationGrants.revokedAt)
      )
    )
    .all();
  for (const grant of picked) {
    tx.insert(connectionOperationGrants)
      .values({ ...grant, id: randomUUID(), subjectId: to })
      .onConflictDoNothing()
      .run();
  }
}

/**
 * Take back what {@link carryConnectionChoices} gave a new chat that never started.
 *
 * @param tx - The transaction that removes the new chat's row.
 * @param sessionId - The chat that never started.
 */
export function dropConnectionChoices(tx: Db | DbTransaction, sessionId: string): void {
  tx.delete(sessionConnectionOverrides)
    .where(eq(sessionConnectionOverrides.sessionId, sessionId))
    .run();
  tx.delete(connectionOperationGrants)
    .where(
      and(
        eq(connectionOperationGrants.subjectType, 'session'),
        eq(connectionOperationGrants.subjectId, sessionId)
      )
    )
    .run();
}
