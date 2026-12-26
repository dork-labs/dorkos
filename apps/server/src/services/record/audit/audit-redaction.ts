/**
 * What the audit log sweeps out of a row before it is hashed (spec
 * `audit-trail` §3.3): credential shapes in free text, and the values of any
 * changed field named like a secret. Split from `audit-log.ts` so the writer
 * reads as the writer; `AuditLog.record` is the only caller of the change
 * sweep, and the runtime tool recorder also sweeps its own short target here.
 *
 * @module services/record/audit/audit-redaction
 */
import { SENSITIVE_CONFIG_KEYS } from '@dorkos/shared/config-schema';
import type { AuditChange } from '@dorkos/shared/audit-schemas';
import { isSecretName, REDACTED, sweepSecretText } from '@dorkos/shared/secret-text';
export { sweepSecretText };

/** How long a free-text field may be, after redaction. */
const MAX_TEXT = 2_000;

/** The longest stretch of a free-text field that is swept; the rest is cut. */
const MAX_SWEPT = 16_000;

/**
 * Sweep anything that looks like a password or key out of a string, and cap
 * its length. Best effort, as every pattern sweep is; the rule that makes it
 * enough is that callers never put a secret's value in an event on purpose.
 *
 * The input is cut to {@link MAX_SWEPT} before the sweep, so no caller can make
 * one record expensive, and to {@link MAX_TEXT} after it. Sweeping before the
 * final cut matters: cutting first can leave the start of a secret too short to
 * be recognised. Exported so a caller that cuts a value shorter still (a
 * runtime tool's target) can sweep it first.
 *
 * @param text - The free text to sweep.
 */
export function redactAuditText(text: string): string {
  const swept = sweepSecretText(text.slice(0, MAX_SWEPT));
  return swept.length <= MAX_TEXT ? swept : `${swept.slice(0, MAX_TEXT - 1)}…`;
}

/**
 * Text as SQLite stores it: UTF-8, with half of a two-part character replaced.
 *
 * @param text - Any string.
 */
export function storableText(text: string): string {
  return Buffer.from(text, 'utf8').toString('utf8');
}

/**
 * Redact every string inside a JSON-compatible value, and empty the value of
 * any member whose name says it is a secret (unless it is a number or a
 * yes/no, which no secret is).
 */
function redactDeep(value: unknown): unknown {
  if (typeof value === 'string') return redactAuditText(value);
  if (Array.isArray(value)) return value.map(redactDeep);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, inner]) => [
        key,
        // A number or a yes/no under a secret-sounding name (`passwordMinLength:
        // 8`) is a setting, not a secret, so it is kept.
        isSecretName(key) && typeof inner !== 'number' && typeof inner !== 'boolean'
          ? REDACTED
          : redactDeep(inner),
      ])
    );
  }
  return value;
}

const SENSITIVE = new Set<string>(SENSITIVE_CONFIG_KEYS);

/**
 * Whether a changed field is a secret: listed in `SENSITIVE_CONFIG_KEYS`, or
 * any segment of its path is named like one (`connectors.composio.apiKey`).
 */
function isSecretField(field: string): boolean {
  return SENSITIVE.has(field) || field.split('.').some(isSecretName);
}

/**
 * A change list with secret fields emptied and every value swept.
 *
 * @param change - The change list as the caller handed it.
 */
export function redactChange(change: AuditChange[]): AuditChange[] {
  return change.map((entry) =>
    isSecretField(entry.field)
      ? { field: entry.field, redacted: true }
      : {
          field: entry.field,
          ...('before' in entry ? { before: redactDeep(entry.before) } : {}),
          ...('after' in entry ? { after: redactDeep(entry.after) } : {}),
          ...(entry.redacted ? { redacted: true } : {}),
        }
  );
}
