/**
 * How the agent registry reads an id that may be an old name (DOR-5604,
 * DOR-5632): the row with exactly that id first, else the old name's folded id,
 * by the fold the boot step recorded and then the fold itself. And the one
 * refusal a folded id needs while its agent still has its old name: no other
 * folder may take it.
 *
 * @module mesh/agent-id-lookups
 */
import { eq } from 'drizzle-orm';
import { agents, type Db } from '@dorkos/db';
import {
  FOLDED_AGENT_ID_PREFIX,
  agentIdFoldConfigured,
  currentAgentIdOf,
  foldAgentId,
} from '@dorkos/shared/agent-id-fold';
import { AGENT_ID_PATTERN } from '@dorkos/shared/dork-ref';

/** Whether a row with exactly this id exists. */
function hasRow(db: Db, id: string): boolean {
  return db.select({ id: agents.id }).from(agents).where(eq(agents.id, id)).get() !== undefined;
}

/**
 * The id a name stands for here: the row with exactly that id when there is
 * one (a ULID, or an old name whose move has not landed yet), else the old name
 * folded.
 *
 * @param db - The database.
 * @param name - An agent's id or old name.
 */
export function agentIdOf(db: Db, name: string): string {
  if (AGENT_ID_PATTERN.test(name) || hasRow(db, name)) return name;
  return currentAgentIdOf(name) ?? name;
}

/**
 * Whether `oldId` is a name not yet moved to `newId` by the boot fold. With
 * the fold off, what `oldId` folds to can't be known, so any id with the
 * folded time part may be it (DOR-5632, S-A).
 *
 * @param oldId - A row's id.
 * @param newId - An id being registered.
 */
export function awaitsFold(oldId: string, newId: string): boolean {
  if (AGENT_ID_PATTERN.test(oldId)) return false;
  if (!agentIdFoldConfigured()) {
    return AGENT_ID_PATTERN.test(newId) && newId.startsWith(FOLDED_AGENT_ID_PREFIX);
  }
  return foldAgentId(oldId) === newId;
}

/**
 * Whether an agent at another folder still has the old name `id` folds from
 * (Security's S-A): its boot move has not landed, so `id` is already its, and a
 * scan, adoption or sync of a second folder carrying it is refused. With the
 * fold off, any folded id is refused while such an agent exists.
 *
 * @param db - The database.
 * @param id - The id being registered.
 * @param projectPath - The folder registering it.
 */
export function heldByOldName(db: Db, id: string, projectPath: string): boolean {
  if (!AGENT_ID_PATTERN.test(id)) return false;
  return db
    .select({ id: agents.id, projectPath: agents.projectPath })
    .from(agents)
    .all()
    .some((row) => row.projectPath !== projectPath && awaitsFold(row.id, id));
}

/**
 * An agent reference as a row keeps it: an old agent name an agent file still
 * carries (`reportsTo`, `createdBy`) becomes that agent's id, by a fold that
 * may carry what grants (Security's P3, as the boot step's own patch of agent
 * files); anything else, a person's account included, is kept as written.
 *
 * @param db - The database.
 * @param value - The reference as the file holds it.
 */
export function agentRefOf(db: Db, value: string | null | undefined): string | null {
  if (!value || AGENT_ID_PATTERN.test(value)) return value ?? null;
  const folded = currentAgentIdOf(value, { grants: true });
  return folded && hasRow(db, folded) ? folded : value;
}
