/**
 * What another computer's Activity line may say, before Activity or a model
 * reads it (security review of #5611, Should 1; step W14). This Mac's own
 * lines never pass through here (R1).
 *
 * - Its event is one a computer reports, from a closed list: the producers
 *   that report Activity records today. A producer that moves onto records
 *   adds its event here in the same change.
 * - Its resource id has every control and format character dropped, and is
 *   at most {@link COMPUTER_RESOURCE_ID_MAX} characters, enough for a folder.
 * - Its facts keep only plain keys, with every string inside cleaned the same
 *   way. A `sessionId` fact is dropped: it names a chat the audit tee would
 *   take as the row's own (`activity-tee.ts`), and a computer's record names
 *   its chat only where the space checked it (security S-F, review of #5567).
 *
 * @module services/runs/records/clean
 */

/** The events another computer's Activity line may name. */
export const COMPUTER_ACTIVITY_EVENTS: ReadonlySet<string> = new Set([
  'repo_config.paused',
  'repo_config.running',
  'codex_secret_file.appeared',
]);

/** Most characters of another computer's resource id. */
const COMPUTER_RESOURCE_ID_MAX = 1_024;

/** Characters a row never shows when another computer wrote them: controls, format characters, line and paragraph separators. */
const UNSHOWN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** A fact's key another computer may use. */
const PLAIN_KEY = /^[A-Za-z0-9_.-]{1,100}$/;

/** Keys never taken from another computer's facts. */
const DROPPED_KEYS: ReadonlySet<string> = new Set([
  'sessionId',
  '__proto__',
  'constructor',
  'prototype',
]);

/**
 * Text with every unshown character dropped, kept as it is otherwise (a tool's input).
 *
 * @param text - Another computer's text.
 */
export function stripUnshown(text: string): string {
  return text.replace(UNSHOWN, '');
}

/**
 * Text with every unshown character dropped, or `undefined` when nothing is left.
 *
 * @param text - Another computer's text.
 */
export function cleanText(text: string): string | undefined {
  const shown = text.replace(UNSHOWN, '').trim();
  return shown.length > 0 ? shown : undefined;
}

/**
 * What this home calls the computer that reported a record.
 *
 * @param ports - What this home names its linked computers from.
 * @param ports.computerName - A computer's name, or `undefined` when it has none.
 * @param hostId - The computer, as a `dork:host:` reference.
 */
export function computerWord(
  ports: { computerName?: (hostId: string) => string | undefined },
  hostId: string
): string {
  const name = ports.computerName?.(hostId);
  return (name !== undefined ? cleanText(name) : undefined) ?? 'a linked computer';
}

/**
 * Another computer's resource id: cleaned and capped, or `undefined` when it
 * is too long or nothing is left.
 *
 * @param id - The record's resource id.
 */
export function cleanResourceId(id: string): string | undefined {
  const shown = cleanText(id);
  return shown !== undefined && shown.length <= COMPUTER_RESOURCE_ID_MAX ? shown : undefined;
}

/** A fact's value with every string inside it cleaned; keys that are not plain are dropped. */
function cleanValue(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(UNSHOWN, '');
  if (Array.isArray(value)) return value.map(cleanValue);
  if (value !== null && typeof value === 'object') {
    return cleanFacts(value as Record<string, unknown>);
  }
  return value;
}

/**
 * Another computer's facts, with only plain keys and every string cleaned.
 *
 * @param facts - The record's facts.
 */
export function cleanFacts(facts: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(facts)) {
    if (!PLAIN_KEY.test(key) || DROPPED_KEYS.has(key)) continue;
    out[key] = cleanValue(value);
  }
  return out;
}
