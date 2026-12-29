/**
 * The owner's programs: their API keys, joined with what the owner set for
 * each (`program_callers`, spec `send-to-an-agent` §8.1, DOR-5313).
 *
 * The key's name, state and dates live in Better Auth's `apikey` table; the
 * level, the switch and the reach in `program_callers`, whose one writer is
 * this module. A key with no row reads as the lowest level, untrusted, with its
 * own conversations only.
 *
 * Every read is scoped to one owner: a key another account owns reads exactly
 * as a key that does not exist.
 *
 * @module services/core/auth/programs/program-store
 */
import {
  ProgramLevelSchema,
  type ProgramLevel,
  type ProgramReach,
} from '@dorkos/shared/program-schemas';
import { and, apikey, eq, inArray, isNull, programCallers, sql, type Db } from '@dorkos/db';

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
  /** Whether its owner turned on Files on this computer; null when never asked. */
  readonly files: boolean | null;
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
  readonly files?: boolean;
}

/** A name for a key that has none: "Program" and its stored first characters (spec §8.5). */
function nameOf(name: string | null, start: string | null): string {
  if (name && name.trim().length > 0) return name;
  return start ? `Program ${start}` : 'Program';
}

/**
 * A stored level, or null for Read only. Only the API writes a level, and it
 * takes the four named ones alone, so anything else (a value that does not
 * parse) reads as the lowest.
 */
function levelOf(json: string | null): ProgramLevel | null {
  if (json === null) return null;
  try {
    const parsed = ProgramLevelSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The owner's keys with their rows. */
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
      files: programCallers.files,
    })
    .from(apikey)
    .leftJoin(programCallers, eq(programCallers.keyId, apikey.id));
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
    files: row.files ?? null,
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
  return selectPrograms(db).where(eq(apikey.referenceId, ownerId)).all().map(toStored);
}

/**
 * One of the owner's programs, or `undefined` for a key that does not exist,
 * or belongs to another account: the two read alike.
 *
 * @param db - The server's database.
 * @param ownerId - The owner's account id.
 * @param programId - The key's record id.
 */
export function getProgram(db: Db, ownerId: string, programId: string): StoredProgram | undefined {
  const row = selectPrograms(db)
    .where(and(eq(apikey.id, programId), eq(apikey.referenceId, ownerId)))
    .get();
  return row ? toStored(row) : undefined;
}

/**
 * The switch a change leaves: off with a reach of its own chats, else what the
 * change says, else as it was. Null, never asked, is only ever a key from before
 * the switch: a key set for the first time, or just given all chats, was asked.
 */
function filesAfter(
  row: { reach: ProgramReach; files: boolean | null } | undefined,
  change: ProgramChange
): boolean | null {
  if (change.reach === 'own') return false;
  if (change.files !== undefined) return change.files;
  if (row === undefined || (change.reach === 'all' && row.reach === 'own')) return false;
  return row.files;
}

/**
 * Write what the owner set for a program, and its name: only the fields the
 * change names, merged onto the row as it stands inside one transaction, so a
 * rename never writes back a level another change just lowered. Setting the
 * reach clears the upgrade's carried-over mark: the reach is now chosen. A key
 * narrowed to its own chats has its files turned off with it.
 *
 * @param db - The server's database.
 * @param programId - The key's record id, already checked to be the owner's.
 * @param change - What to change.
 * @param setBy - The account that made the change.
 */
export function writeProgram(
  db: Db,
  programId: string,
  change: ProgramChange,
  setBy: string
): void {
  db.transaction((tx) => {
    const row = tx.select().from(programCallers).where(eq(programCallers.keyId, programId)).get();
    const level =
      change.level === undefined
        ? (row?.levelJson ?? null)
        : change.level === null
          ? null
          : JSON.stringify(change.level);
    const reach = change.reach ?? row?.reach ?? 'own';
    const values = {
      levelJson: level,
      wordsTrusted: change.wordsTrusted ?? row?.wordsTrusted ?? false,
      reach,
      files: filesAfter(row, change),
      carriedOver: change.reach === undefined ? (row?.carriedOver ?? false) : false,
      setBy,
      updatedAt: new Date().toISOString(),
    };
    if (change.name !== undefined) {
      tx.update(apikey)
        .set({ name: change.name, updatedAt: new Date() })
        .where(eq(apikey.id, programId))
        .run();
    }
    tx.insert(programCallers)
      .values({ keyId: programId, ...values })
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
 * The owner's programs whose reach is still the one an upgrade kept, for the
 * owner's notice (spec §8.5), oldest key first. Scoped to the owner as the
 * list is, so the notice never names a key the owner can't see or set.
 *
 * @param db - The server's database.
 * @param ownerId - The install owner's account id.
 */
export function carriedOverPrograms(
  db: Db,
  ownerId: string
): { programId: string; name: string }[] {
  return selectPrograms(db)
    .where(and(eq(programCallers.carriedOver, true), eq(apikey.referenceId, ownerId)))
    .all()
    .sort(
      (a, b) =>
        a.createdAt.getTime() - b.createdAt.getTime() || (a.programId < b.programId ? -1 : 1)
    )
    .map((row) => ({ programId: row.programId, name: nameOf(row.name, row.start) }));
}

/**
 * The owner's programs with this reach whose Files on this computer was never
 * set, oldest key first. A key with no settings row was never one to ask about.
 *
 * @param db - The server's database.
 * @param ownerId - The install owner's account id; none has no programs.
 * @param reach - Which reach to look at.
 */
export function filesUnsetPrograms(
  db: Db,
  ownerId: string | undefined,
  reach: ProgramReach
): StoredProgram[] {
  if (ownerId === undefined) return [];
  return selectPrograms(db)
    .where(
      and(
        eq(apikey.referenceId, ownerId),
        eq(programCallers.reach, reach),
        isNull(programCallers.files)
      )
    )
    .all()
    .map(toStored)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
}

/**
 * Store Files on this computer as off for programs whose switch was never set.
 *
 * @param db - The server's database.
 * @param programIds - The keys' record ids.
 */
export function storeFilesOff(db: Db, programIds: string[]): void {
  if (programIds.length === 0) return;
  db.update(programCallers)
    .set({ files: false })
    .where(and(inArray(programCallers.keyId, programIds), isNull(programCallers.files)))
    .run();
}

/**
 * The names the owner gave these programs, for the owner's view of who held a
 * claim (DOR-5463). A key with no name reads as "Program": never its stored
 * first characters, nor its id. A key that is gone is absent.
 *
 * @param db - The server's database.
 * @param keyIds - The keys' record ids.
 */
export function programNamesOf(db: Db, keyIds: readonly string[]): Map<string, string> {
  if (keyIds.length === 0) return new Map();
  return new Map(
    db
      .select({ id: apikey.id, name: apikey.name })
      .from(apikey)
      .where(inArray(apikey.id, [...keyIds]))
      .all()
      .map((row) => [row.id, row.name?.trim() ? row.name.trim() : 'Program'])
  );
}

/**
 * The programs among these whose keys still work: known, turned on, not
 * expired. What
 * keeps a program's claims alive (DOR-5463): a key that fails this has its
 * claims ended.
 *
 * @param db - The server's database.
 * @param keyIds - The keys' record ids.
 * @param now - The clock, in epoch milliseconds.
 */
export function liveProgramIds(
  db: Db,
  keyIds: readonly string[],
  now: number = Date.now()
): Set<string> {
  return new Set(liveProgramSettings(db, keyIds, now).keys());
}

/**
 * The same programs as {@link liveProgramIds}, each with what it may read and
 * its level now.
 *
 * @param db - The server's database.
 * @param keyIds - The keys' record ids.
 * @param now - The clock, in epoch milliseconds.
 */
export function liveProgramSettings(
  db: Db,
  keyIds: readonly string[],
  now: number = Date.now()
): Map<string, Pick<StoredProgram, 'reach' | 'level'>> {
  if (keyIds.length === 0) return new Map();
  const rows = db
    .select({
      id: apikey.id,
      enabled: apikey.enabled,
      expiresAt: apikey.expiresAt,
      reach: programCallers.reach,
      levelJson: programCallers.levelJson,
    })
    .from(apikey)
    .leftJoin(programCallers, eq(programCallers.keyId, apikey.id))
    .where(inArray(apikey.id, [...keyIds]))
    .all();
  return new Map(
    rows
      .filter((row) => row.enabled !== false && (!row.expiresAt || row.expiresAt.getTime() > now))
      .map((row) => [row.id, { reach: row.reach ?? 'own', level: levelOf(row.levelJson) }])
  );
}
