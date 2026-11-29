/**
 * The owner's programs: their API keys, joined with what the owner set for
 * each (`program_callers`, spec `send-to-an-agent` §8.1, DOR-5313).
 *
 * The key's name, state and dates live in Better Auth's `apikey` table; the
 * level, the switch and the reach in `program_callers`, whose one writer is
 * this module. A key with no row reads as the lowest level, untrusted, with its
 * own conversations only. The seeded legacy MCP key is a peer, never a program,
 * so it is never listed, changed or revoked here.
 *
 * Every read is scoped to one owner: a key another account owns reads exactly
 * as a key that does not exist.
 *
 * @module services/core/auth/programs/program-store
 */
import type { ProgramLevel, ProgramReach } from '@dorkos/shared/program-schemas';
import { and, apikey, credentialMarks, eq, isNull, programCallers, sql, type Db } from '@dorkos/db';

/** One program as stored, before anything decides what the caller sees. */
export interface StoredProgram {
  /** The key's record id. */
  readonly programId: string;
  /** Its name; the key's stored first characters stand in when it has none. */
  readonly name: string;
  /** The level its owner set, or null for the lowest. */
  readonly level: ProgramLevel | null;
  /** Whether its words count as the owner's own. */
  readonly wordsTrusted: boolean;
  /** What it may read. */
  readonly reach: ProgramReach;
  /** True while its reach is still the one an upgrade kept. */
  readonly carriedOver: boolean;
  /** False for a key turned off. */
  readonly enabled: boolean;
  /** When the key was made. ISO 8601. */
  readonly createdAt: string;
  /** When it stops working, or null for never. ISO 8601. */
  readonly expiresAt: string | null;
}

/** What the owner may change on one program. */
export interface ProgramChange {
  readonly name?: string;
  readonly level?: ProgramLevel | null;
  readonly wordsTrusted?: boolean;
  readonly reach?: ProgramReach;
}

/** A name for a key that has none: "Program" and its stored first characters (spec §8.5). */
function nameOf(name: string | null, start: string | null): string {
  if (name && name.trim().length > 0) return name;
  return start ? `Program ${start}` : 'Program';
}

/** A stored level, or null for the lowest; a value that does not parse reads as the lowest. */
function levelOf(json: string | null): ProgramLevel | null {
  if (json === null) return null;
  try {
    const parsed = JSON.parse(json) as Partial<ProgramLevel> | null;
    return parsed && typeof parsed.asks === 'string' && typeof parsed.reach === 'string'
      ? ({ asks: parsed.asks, reach: parsed.reach } as ProgramLevel)
      : null;
  } catch {
    return null;
  }
}

/** The owner's keys with their rows, the legacy MCP key left out. */
function selectPrograms(db: Db) {
  return db
    .select({
      programId: apikey.id,
      name: apikey.name,
      start: apikey.start,
      enabled: apikey.enabled,
      createdAt: apikey.createdAt,
      expiresAt: apikey.expiresAt,
      levelJson: programCallers.levelJson,
      wordsTrusted: programCallers.wordsTrusted,
      reach: programCallers.reach,
      carriedOver: programCallers.carriedOver,
    })
    .from(apikey)
    .leftJoin(programCallers, eq(programCallers.keyId, apikey.id))
    .leftJoin(credentialMarks, eq(credentialMarks.keyId, apikey.id));
}

type ProgramRow = Awaited<ReturnType<ReturnType<typeof selectPrograms>['all']>>[number];

/** A joined row as a {@link StoredProgram}. */
function toStored(row: ProgramRow): StoredProgram {
  return {
    programId: row.programId,
    name: nameOf(row.name, row.start),
    level: levelOf(row.levelJson),
    wordsTrusted: row.wordsTrusted ?? false,
    reach: row.reach ?? 'own',
    carriedOver: row.carriedOver ?? false,
    enabled: row.enabled !== false,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
  };
}

/**
 * Every program one owner has, in no particular order.
 *
 * @param db - The server's database.
 * @param ownerId - The owner's account id.
 */
export function listPrograms(db: Db, ownerId: string): StoredProgram[] {
  return selectPrograms(db)
    .where(and(eq(apikey.referenceId, ownerId), isNull(credentialMarks.keyId)))
    .all()
    .map(toStored);
}

/**
 * One of the owner's programs, or `undefined` for a key that does not exist,
 * belongs to another account or is the legacy MCP key: the three read alike.
 *
 * @param db - The server's database.
 * @param ownerId - The owner's account id.
 * @param programId - The key's record id.
 */
export function getProgram(db: Db, ownerId: string, programId: string): StoredProgram | undefined {
  const row = selectPrograms(db)
    .where(
      and(eq(apikey.id, programId), eq(apikey.referenceId, ownerId), isNull(credentialMarks.keyId))
    )
    .get();
  return row ? toStored(row) : undefined;
}

/**
 * Write what the owner set for a program, and its name. Setting the reach
 * clears the upgrade's carried-over mark: the reach is now chosen.
 *
 * @param db - The server's database.
 * @param current - The program as read just before, under the same owner.
 * @param change - What to change.
 * @param setBy - The account that made the change.
 */
export function writeProgram(
  db: Db,
  current: StoredProgram,
  change: ProgramChange,
  setBy: string
): void {
  const level = change.level === undefined ? current.level : change.level;
  const values = {
    levelJson: level === null ? null : JSON.stringify(level),
    wordsTrusted: change.wordsTrusted ?? current.wordsTrusted,
    reach: change.reach ?? current.reach,
    carriedOver: change.reach === undefined ? current.carriedOver : false,
    setBy,
    updatedAt: new Date().toISOString(),
  };
  db.transaction((tx) => {
    if (change.name !== undefined) {
      tx.update(apikey)
        .set({ name: change.name, updatedAt: new Date() })
        .where(eq(apikey.id, current.programId))
        .run();
    }
    tx.insert(programCallers)
      .values({ keyId: current.programId, ...values })
      .onConflictDoUpdate({ target: programCallers.keyId, set: values })
      .run();
  });
}

/**
 * Delete a key and, with it, its row and any mark (`ON DELETE CASCADE`). The
 * gate reads the key table on every request, so the key is refused from the
 * very next one.
 *
 * @param db - The server's database.
 * @param programId - The key's record id, already checked to be the owner's.
 */
export function deleteProgram(db: Db, programId: string): void {
  db.delete(apikey).where(eq(apikey.id, programId)).run();
}

/**
 * Remove every row whose key is gone, as a key deleted while foreign keys
 * were off would leave one (spec §8.1's boot sweep).
 *
 * @param db - The server's database.
 * @returns How many rows were removed.
 */
export function sweepOrphanedPrograms(db: Db): number {
  const result = db
    .delete(programCallers)
    .where(sql`${programCallers.keyId} NOT IN (SELECT ${apikey.id} FROM ${apikey})`)
    .run();
  return result.changes;
}

/**
 * The names of the programs whose reach is still the one an upgrade kept, for
 * the owner's notice (spec §8.5), oldest key first.
 *
 * @param db - The server's database.
 */
export function carriedOverPrograms(db: Db): { programId: string; name: string }[] {
  return selectPrograms(db)
    .where(and(eq(programCallers.carriedOver, true), isNull(credentialMarks.keyId)))
    .all()
    .sort(
      (a, b) =>
        a.createdAt.getTime() - b.createdAt.getTime() || (a.programId < b.programId ? -1 : 1)
    )
    .map((row) => ({ programId: row.programId, name: nameOf(row.name, row.start) }));
}
