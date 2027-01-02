/**
 * What a person chose about each connected account in one chat, for the new id a linked computer
 * gives that chat (step W20 S4a).
 *
 * @module startup/computers/renames/connection-switches
 */
import { and, eq, sessionConnectionOverrides, type Db } from '@dorkos/db';

/**
 * Give a chat's new id the old one's choice for each account, in the caller's transaction. When
 * both ids have one, the new id keeps the stricter: off wins, and so does one that is waiting to
 * be settled or is another agent's. An access picked for the old id alone is not copied, as on a
 * rename on this Mac: the new id then has none to that account until a person gives it some.
 *
 * @param db - The machine store.
 * @param from - The old id.
 * @param to - The new id.
 * @param agentId - The chat's agent.
 */
export function carryConnectionSwitches(db: Db, from: string, to: string, agentId: string): void {
  const switches = sessionConnectionOverrides;
  for (const old of db.select().from(switches).where(eq(switches.sessionId, from)).all()) {
    const its = and(eq(switches.sessionId, to), eq(switches.connectionId, old.connectionId));
    const own = db.select().from(switches).where(its).get();
    if (!own) {
      db.insert(switches)
        .values({ ...old, sessionId: to })
        .run();
      continue;
    }
    db.update(switches)
      .set({
        state: old.state === 'detached' ? 'detached' : own.state,
        agentId: own.agentId === agentId ? old.agentId : own.agentId,
        needsReconciliation: own.needsReconciliation || old.needsReconciliation,
      })
      .where(its)
      .run();
  }
}
