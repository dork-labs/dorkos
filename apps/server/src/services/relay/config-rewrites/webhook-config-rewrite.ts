/**
 * The one-time rewrite of a webhook connection saved before webhooks stopped
 * taking incoming posts (spec `one-wake-and-watchers` §10.6).
 *
 * The old entry kept its address inside an `inbound` part, beside the secret
 * that checked incoming posts. A webhook only sends now, so the address moves
 * up to `config.subject` and the rest of the inbound part goes. The outbound
 * part is left exactly as it was. This module only rewrites in memory and says
 * which secrets the inbound part held; the adapter manager saves the file and
 * then retires those secrets (`retire-inbound-secrets.ts`).
 *
 * @module services/relay/config-rewrites/webhook-config-rewrite
 */

/** The inbound fields that held a secret, by their old labels. */
const INBOUND_SECRET_FIELDS = ['secret', 'previousSecret'] as const;

/** One secret field the old inbound part held, as it was saved. */
export interface RetiredInboundField {
  /** The field's old label, `inbound.secret` or `inbound.previousSecret`. */
  label: string;
  /** What the file held: cleartext, or a credential reference. */
  value: unknown;
}

/** A webhook whose inbound part was dropped, and the secrets that part held. */
export interface RetiredInbound {
  /** The connection's id. */
  id: string;
  /** The secret fields it held; empty when it held none. */
  fields: RetiredInboundField[];
}

/** One entry after the rewrite. */
interface RewrittenEntry {
  /** The entry to parse. */
  entry: unknown;
  /** The entry as it was on disk, kept verbatim if the rewritten one does not parse. */
  original: unknown;
  /** Set when this was an old-shape webhook. */
  retired?: RetiredInbound;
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
 * @returns Each entry to parse, beside its original and what its inbound part held.
 */
export function rewriteOldWebhookEntries(entries: readonly unknown[]): RewrittenEntry[] {
  return entries.map((original) => {
    if (!isRecord(original) || original.type !== 'webhook' || !isRecord(original.config)) {
      return { entry: original, original };
    }
    const { inbound, ...config } = original.config;
    if (inbound === undefined) return { entry: original, original };
    const part = isRecord(inbound) ? inbound : {};
    const fields = INBOUND_SECRET_FIELDS.filter((key) => part[key] !== undefined).map((key) => ({
      label: `inbound.${key}`,
      value: part[key],
    }));
    return {
      entry: {
        ...original,
        config: { ...(part.subject !== undefined && { subject: part.subject }), ...config },
      },
      original,
      retired: { id: typeof original.id === 'string' ? original.id : 'unnamed', fields },
    };
  });
}
