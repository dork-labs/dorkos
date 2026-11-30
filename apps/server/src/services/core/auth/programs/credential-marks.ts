/**
 * The marks a per-user API key can carry (`credential_marks`, DOR-5313).
 *
 * One mark today: `legacy-mcp`, on the key `seedLegacyMcpApiKey` made from the
 * old `config.mcp.apiKey`. That key is shared by whatever was set up with it,
 * so it is a peer in every posture and never a program (spec
 * `send-to-an-agent` §6.2). A key seeded before the mark existed was marked by
 * migration `dor5313_program_callers`, from the seed's fixed name and its empty
 * `start` and `prefix`.
 *
 * @module services/core/auth/programs/credential-marks
 */
import { and, credentialMarks, eq, type Db } from '@dorkos/db';

/** A database or the transaction handle `Db.transaction()` hands its callback. */
type Writer = Pick<Db, 'insert'>;

/**
 * Whether a key is the seeded legacy MCP key.
 *
 * @param db - The server's database.
 * @param keyId - The key's record id.
 */
export function isLegacyMcpKey(db: Db, keyId: string): boolean {
  const row = db
    .select({ keyId: credentialMarks.keyId })
    .from(credentialMarks)
    .where(and(eq(credentialMarks.keyId, keyId), eq(credentialMarks.mark, 'legacy-mcp')))
    .get();
  return row !== undefined;
}

/**
 * Mark a key as the seeded legacy MCP key. Idempotent.
 *
 * @param db - The database, or the transaction that made the key.
 * @param keyId - The key's record id.
 */
export function markLegacyMcpKey(db: Writer, keyId: string): void {
  db.insert(credentialMarks).values({ keyId, mark: 'legacy-mcp' }).onConflictDoNothing().run();
}
