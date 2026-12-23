/**
 * The one-time rewrite of a webhook connection saved before webhooks stopped
 * taking incoming posts (spec `one-wake-and-watchers` §10.6).
 *
 * The old entry kept its address inside an `inbound` part, beside the secret
 * that checked incoming posts. A webhook only sends now, so the address moves
 * up to `config.subject` and the rest of the inbound part, its secret
 * included, is dropped. The outbound part is left exactly as it was. The
 * loader only rewrites what it read; the adapter manager saves the file once
 * through its own queued, owner-only save, then deletes the inbound secret from
 * the credential store, where an install that had started already moved it. A
 * later load finds nothing left to rewrite.
 *
 * @module services/relay/config-rewrites/webhook-config-rewrite
 */
import { logger } from '../../../lib/logger.js';
import type { CredentialStore } from '../../core/credential-provider.js';
import { legacySecretKeyFor, secretKeyFor } from '../adapter-secret-policy.js';

/** The field the old inbound secret was stored under. */
const INBOUND_SECRET_FIELD = 'inbound.secret';

/** The entries as they should now read, and the ids of the webhooks rewritten. */
interface WebhookRewrite {
  entries: unknown[];
  rewrittenIds: string[];
}

/** A plain object, as JSON gives one. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Rewrite every webhook entry still in the old shape: `inbound.subject`
 * becomes `subject`, and the rest of `inbound` goes. Any other entry, and a
 * webhook already in the new shape, is returned as it was.
 *
 * @param entries - The raw entries from `adapters.json`.
 * @returns The entries to parse, and which webhooks changed.
 */
export function rewriteOldWebhookEntries(entries: readonly unknown[]): WebhookRewrite {
  const rewrittenIds: string[] = [];
  const rewritten = entries.map((entry) => {
    if (!isRecord(entry) || entry.type !== 'webhook' || !isRecord(entry.config)) return entry;
    const { inbound, ...config } = entry.config;
    if (inbound === undefined) return entry;
    const subject = isRecord(inbound) ? inbound.subject : undefined;
    rewrittenIds.push(typeof entry.id === 'string' ? entry.id : 'unnamed');
    return {
      ...entry,
      config: { ...(subject !== undefined && { subject }), ...config },
    };
  });
  return { entries: rewritten, rewrittenIds };
}

/**
 * Finish a rewrite: queue the save at once, in the caller's tick, wait for it,
 * then delete each rewritten webhook's stored inbound secret, under its current
 * and its pre-DOR-3271 name, and name each webhook in the log, never a secret.
 * Nothing rewritten saves nothing. A failed save is logged, not thrown, and
 * deletes nothing: the connections still run from what was read, and the next
 * load tries the rewrite again.
 *
 * @param rewrittenIds - The webhooks {@link rewriteOldWebhookEntries} changed.
 * @param save - Queues the save of the rewritten file.
 * @param store - The credential store an older install moved the secret into.
 */
export async function finishWebhookRewrite(
  rewrittenIds: readonly string[],
  save: () => Promise<void>,
  store: CredentialStore
): Promise<void> {
  if (rewrittenIds.length === 0) return;
  // Called before any await, so the save is queued in the same tick as the edit.
  const saved = save();
  try {
    await saved;
  } catch (err) {
    logger.warn('[AdapterConfig] Could not save the rewritten webhook settings:', err);
    return;
  }
  for (const id of rewrittenIds) {
    for (const name of [
      secretKeyFor(id, INBOUND_SECRET_FIELD),
      legacySecretKeyFor(id, INBOUND_SECRET_FIELD),
    ]) {
      try {
        await store.delete(name);
      } catch (err) {
        logger.warn(`[AdapterConfig] Could not delete webhook '${id}''s old inbound secret:`, err);
      }
    }
    logger.info(
      `[AdapterConfig] Webhook '${id}' no longer takes incoming posts: its inbound settings ` +
        `were removed from adapters.json and its address kept.`
    );
  }
}
