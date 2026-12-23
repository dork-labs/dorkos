/**
 * The one-time rewrite of a webhook connection saved before webhooks stopped
 * taking incoming posts (spec `one-wake-and-watchers` §10.6).
 *
 * The old entry kept its address inside an `inbound` part, beside the secret
 * that checked incoming posts. A webhook only sends now, so the address moves
 * up to `config.subject` and the rest of the inbound part, its secret
 * included, is dropped. The outbound part is left exactly as it was. The
 * loader saves the rewritten file once, owner-only, through its own writer; a
 * later load finds nothing left to rewrite.
 *
 * @module services/relay/config-rewrites/webhook-config-rewrite
 */
import { logger } from '../../../lib/logger.js';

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
 * Save the rewritten file once, naming each webhook it changed and never a
 * secret. A failed save is logged, not thrown: the connections still load from
 * what was read, and the next load tries the rewrite again.
 *
 * @param rewrittenIds - The webhooks {@link rewriteOldWebhookEntries} changed.
 * @param save - Writes the file through the loader's own owner-only writer.
 */
export async function saveWebhookRewrite(
  rewrittenIds: readonly string[],
  save: () => Promise<void>
): Promise<void> {
  if (rewrittenIds.length === 0) return;
  try {
    await save();
  } catch (err) {
    logger.warn('[AdapterConfig] Could not save the rewritten webhook settings:', err);
    return;
  }
  for (const id of rewrittenIds) {
    logger.info(
      `[AdapterConfig] Webhook '${id}' no longer takes incoming posts: its inbound settings ` +
        `were removed from adapters.json and its address kept.`
    );
  }
}
