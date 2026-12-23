/**
 * Retire the secrets an old webhook's inbound part held, once the rewritten
 * `adapters.json` is saved (spec `one-wake-and-watchers` §10.6; Security's
 * conditions C6 and Q1 on DOR-5171).
 *
 * Each secret is in one of three shapes. A `file:` reference this connection
 * minted names an entry in the encrypted store: that entry is deleted. An
 * `env:` or `keychain:` reference, or a `file:` one naming somebody else's
 * entry, belongs to the person: only the reference goes, with the file. A
 * cleartext secret went with the file. The labels also leave the connection's
 * approvals record. Each connection gets one audit entry saying which fields
 * went, in which shape, and whether the store delete worked; never a value or
 * a reference name.
 *
 * @module services/relay/config-rewrites/retire-inbound-secrets
 */
import { parseCredentialReference } from '@dorkos/shared/config-schema';
import { logger } from '../../../lib/logger.js';
import type { RecordAuditInput } from '../../record/audit/audit-trail.js';
import type { CredentialStore } from '../../core/credential-provider.js';
import { legacySecretKeyFor, secretKeyFor } from '../adapter-secret-policy.js';
import { readApprovalRecord, writeApprovalRecord } from '../adapter-secrets.js';
import type { RetiredInbound } from './webhook-config-rewrite.js';

/** Writes one audit entry; set at startup, since the relay may not import the audit trail. */
let recordAudit: ((input: RecordAuditInput) => unknown) | undefined;

/**
 * Give the rewrite its audit writer. Called once at startup; before that, and in
 * a test that never calls it, the retire step writes no audit entry.
 *
 * @param record - Records one audit event (the trail's `recordAudit`).
 */
export function setInboundRetireAudit(record: (input: RecordAuditInput) => unknown): void {
  recordAudit = record;
}

/** Where a retired secret was kept. */
type InboundShape = 'stored' | 'reference' | 'cleartext';

/** One retired field, as the audit entry records it. */
interface RetiredField {
  label: string;
  shape: InboundShape;
  /** For a stored secret: whether its store entry was deleted. */
  deleted?: boolean;
}

/** The store entry this connection minted for `label`, when `value` names it. */
function ownStoreEntry(id: string, label: string, value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const parsed = parseCredentialReference(value);
  if (parsed?.scheme !== 'file') return undefined;
  const own = [secretKeyFor(id, label), legacySecretKeyFor(id, label)];
  return own.includes(parsed.value) ? parsed.value : undefined;
}

/** Retire one field: delete its own store entry, or note what went with the file. */
async function retireField(
  id: string,
  label: string,
  value: unknown,
  store: CredentialStore
): Promise<RetiredField> {
  const entry = ownStoreEntry(id, label, value);
  if (entry === undefined) {
    const isReference = typeof value === 'string' && parseCredentialReference(value) !== null;
    return { label, shape: isReference ? 'reference' : 'cleartext' };
  }
  try {
    await store.delete(entry);
    return { label, shape: 'stored', deleted: true };
  } catch (err) {
    logger.warn(`[AdapterConfig] Could not delete webhook '${id}' field '${label}':`, err);
    return { label, shape: 'stored', deleted: false };
  }
}

/** Drop the retired labels from the connection's approvals record. */
async function dropApprovals(id: string, labels: string[], store: CredentialStore): Promise<void> {
  try {
    const record = await readApprovalRecord(store, id);
    if (!labels.some((label) => record.refs.has(label))) return;
    const refs = new Map([...record.refs].filter(([label]) => !labels.includes(label)));
    await writeApprovalRecord(store, id, { ...record, refs });
  } catch (err) {
    logger.warn(`[AdapterConfig] Could not update webhook '${id}' approvals:`, err);
  }
}

/** One plain line for the app: which fields went, and how. */
function summaryOf(id: string, fields: RetiredField[]): string {
  const parts = fields.map(({ label, shape, deleted }) =>
    shape === 'stored'
      ? `${label} (stored; ${deleted ? 'deleted' : 'could not be deleted'})`
      : `${label} (${shape === 'reference' ? 'a reference, left in place' : 'in the file'})`
  );
  const what = parts.length > 0 ? `: removed ${parts.join(', ')}` : '';
  return `Webhook ${id} no longer takes incoming posts${what}`;
}

/**
 * Finish a rewrite: queue the save at once, in the caller's tick, wait for it,
 * then retire each webhook's inbound secrets. Nothing rewritten saves nothing.
 * A failed save is logged, not thrown, and retires nothing: the connections
 * still run from what was read, and the next load tries the rewrite again.
 *
 * @param retired - The webhooks the loader rewrote and could read.
 * @param save - Queues the save of the rewritten file.
 * @param store - The encrypted credential store.
 */
export async function finishWebhookRewrite(
  retired: readonly RetiredInbound[],
  save: () => Promise<void>,
  store: CredentialStore
): Promise<void> {
  if (retired.length === 0) return;
  // Called before any await, so the save is queued in the same tick as the edit.
  const saved = save();
  try {
    await saved;
  } catch (err) {
    logger.warn('[AdapterConfig] Could not save the rewritten webhook settings:', err);
    return;
  }
  for (const { id, fields } of retired) {
    const done: RetiredField[] = [];
    for (const { label, value } of fields) done.push(await retireField(id, label, value, store));
    await dropApprovals(
      id,
      fields.map(({ label }) => label),
      store
    );
    recordAudit?.({
      action: 'relay.webhook_inbound_removed',
      operation: 'remove',
      target: { type: 'connection', id, name: id },
      outcome: done.some(({ deleted }) => deleted === false) ? 'failed' : 'ok',
      change: done.map(({ label, shape, deleted }) => ({
        field: label,
        before: shape,
        ...(deleted !== undefined && { after: deleted ? 'deleted' : 'delete failed' }),
      })),
      summary: summaryOf(id, done),
    });
    logger.info(
      `[AdapterConfig] Webhook '${id}' no longer takes incoming posts: its inbound settings ` +
        `were removed from adapters.json and its address kept.`
    );
  }
}
