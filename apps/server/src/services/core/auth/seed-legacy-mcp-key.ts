/**
 * Legacy MCP key seeding — the one-time migration that folds a pre-auth global
 * `dork_mcp_*` key into the per-user Better Auth API key model (accounts-and-auth
 * P1, task 1.4).
 *
 * Before this spec, external MCP access used a single global key stored at
 * `config.mcp.apiKey` (minted by the now-removed `POST /api/config/mcp/generate-key`).
 * The rewritten MCP auth middleware accepts per-user Better Auth API keys instead.
 * To keep an upgrading user's existing MCP clients working without them re-issuing
 * a key, {@link seedLegacyMcpApiKey} takes the exact legacy key value and stores it
 * as an owner-owned Better Auth API key, then clears `config.mcp.apiKey` so the
 * compat path in `middleware/mcp-auth.ts` retires itself.
 *
 * ## Why a direct row insert
 *
 * The installed `@better-auth/api-key` `createApiKey` endpoint always generates the
 * key material itself (its body schema has no `key` field), so it cannot preserve
 * the caller's existing `dork_mcp_*` value. Seeding therefore inserts the row
 * through the Drizzle adapter directly, hashing the plaintext with the plugin's own
 * {@link defaultKeyHasher} (SHA-256 → base64url, no padding) so `verifyApiKey`
 * finds it by the same hashed lookup it uses for plugin-minted keys. Every other
 * column is left to its schema default, which matches what `createApiKey` writes.
 *
 * ## Idempotency and the two seams
 *
 * Seeding is driven twice — once at startup (`index.ts`, after `initAuth`) for an
 * instance whose owner already exists, and once from the owner-creation database
 * hook (`createAuth`) so enabling login mid-upgrade seeds without a restart. Both
 * call this function. It is idempotent: the primary guard is `config.mcp.apiKey`
 * being non-null (cleared in the same operation), and a secondary guard skips the
 * insert when a row with the same hashed key already exists. It never throws — a
 * failure is logged and swallowed so it can never block server startup or owner
 * sign-up.
 *
 * @module services/core/auth/seed-legacy-mcp-key
 */
import { apikey, eq, type Db } from '@dorkos/db';
import { defaultKeyHasher } from '@better-auth/api-key';
import { configManager } from '../config-manager.js';
import { logConfigWrite } from '../operator/config-write.js';
import { logger, logError } from '../../../lib/logger.js';
import { findOwnerAccount } from './accounts.js';
import { markLegacyMcpKey } from './programs/credential-marks.js';

/** The name attached to the seeded key so it is recognizable in the API-key list UI. */
const SEEDED_KEY_NAME = 'Legacy MCP key';

/**
 * Seed a lingering `config.mcp.apiKey` as an owner-owned Better Auth API key, then
 * clear it. No-op (returns early) when there is no legacy key or no owner account.
 * Idempotent and non-throwing — safe to call at startup and from the owner-creation
 * hook.
 *
 * @param db - The server's Drizzle database (the same handle passed to `initAuth`).
 */
export async function seedLegacyMcpApiKey(db: Db): Promise<void> {
  try {
    const mcp = configManager.get('mcp');
    const legacyKey = mcp?.apiKey ?? null;
    // Primary idempotency guard: once seeded (and cleared) there is nothing to do.
    if (!legacyKey) return;

    const owner = findOwnerAccount(db);
    // Without an owner there is no user to own the key. Leave the legacy value in
    // place; the mcp-auth compat window keeps it working until an owner exists.
    if (!owner) return;

    const hashed = await defaultKeyHasher(legacyKey);

    // Secondary guard: never create a duplicate row for the same key material
    // (e.g. a prior run that inserted the row but failed before clearing config).
    const existing = db.select({ id: apikey.id }).from(apikey).where(eq(apikey.key, hashed)).get();
    // The key and its mark land together: the mark is what keeps it a peer and
    // never a program (`programs/credential-marks.ts`, DOR-5313).
    db.transaction((tx) => {
      const keyId = existing?.id ?? crypto.randomUUID();
      if (!existing) {
        insertSeededKey(tx, keyId, owner.id, hashed);
      }
      markLegacyMcpKey(tx, keyId);
    });

    // Clear the legacy value in the same operation so the primary guard trips on
    // every subsequent run. Preserve the rest of the mcp block.
    configManager.set('mcp', { ...mcp, apiKey: null });
    // Never log the key value itself — `logConfigWrite` names paths only, which
    // is exactly why a secret-clearing write can be logged at all.
    logConfigWrite('the MCP key migration', 'mcp', mcp, configManager.get('mcp'));
    logger.info('[Auth] Seeded legacy MCP API key as an owner-owned Better Auth key');
  } catch (err) {
    logger.error('[Auth] Failed to seed legacy MCP API key', logError(err));
  }
}

/**
 * Clear a key from before per-user keys, still in `config.json`: what a hub
 * does when it signs everyone out, since the gate would otherwise still take
 * it. Never sets one, and names the path only in its log line.
 *
 * @param subsystem - Who clears it, for the config change log.
 * @returns Whether there was one to clear.
 */
export function clearLegacyMcpKey(subsystem: string): boolean {
  const mcp = configManager.get('mcp');
  if (!mcp?.apiKey) return false;
  configManager.set('mcp', { ...mcp, apiKey: null });
  logConfigWrite(subsystem, 'mcp', mcp, configManager.get('mcp'));
  return true;
}

/**
 * Insert the seeded key's row.
 *
 * @param tx - The transaction the mark lands in too.
 * @param id - The new key's record id.
 * @param ownerId - The owner account that owns it.
 * @param hashed - The legacy key, hashed as Better Auth stores keys.
 */
function insertSeededKey(
  tx: Pick<Db, 'insert'>,
  id: string,
  ownerId: string,
  hashed: string
): void {
  const now = new Date();
  tx.insert(apikey)
    .values({
      id,
      referenceId: ownerId,
      name: SEEDED_KEY_NAME,
      key: hashed,
      prefix: null,
      start: null,
      enabled: true,
      createdAt: now,
      updatedAt: now,
      // configId, rate-limit fields, requestCount, remaining, expiresAt all
      // take their schema defaults. The rate-limit ones read as "10 per 24h"
      // and never apply: the plugin is configured with `rateLimit.enabled:
      // false`, which short-circuits before those columns are read (DOR-489).
    })
    .run();
}
