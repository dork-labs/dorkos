/**
 * The rules copy's signing labels and its canonical bytes (spec
 * `space-computer-contract` §5.6 and §5.10, step W10, DOR-5166).
 *
 * **The home's key signs only what its label list names.** Each label is one
 * whole line, ending in a newline, and none is a prefix of another. Signed
 * bytes start with exactly one of them, and the check reads the raw bytes'
 * first line before anything is parsed, so a signature over one kind of
 * message never stands in for another kind:
 *
 * - {@link SESSION_RELAY_LABEL_LINE}: the handshake answers `welcome` and
 *   `refuse`, and the link answer `link-response`.
 * - {@link AGENT_RULES_LABEL_LINE}: the rules copy.
 *
 * A computer's own key signs `finish` and `link-request` under the relay
 * label, and never anything under the rules label.
 *
 * **The canonical encoding** of a copy is its label line, then the body as
 * JSON with no spaces and every object's keys in code-unit order, at every
 * depth. The decoder checks the label on the raw bytes first, then parses the
 * rest and encodes it again: bytes that differ (a duplicate key, keys out of
 * order, extra spaces, another spelling of a number) are refused, so exactly
 * one byte string stands for each copy.
 *
 * This module holds the labels and the bytes only. The copy's fields and the
 * `rules.put` and `rules.drop` frames come with W10's next slice.
 *
 * @module shared/wire/rules
 */
import { SESSION_RELAY_TRANSCRIPT_LABEL } from '../session-relay.js';

/** The label line of every session relay transcript the home signs. */
export const SESSION_RELAY_LABEL_LINE = `${SESSION_RELAY_TRANSCRIPT_LABEL}\n`;

/** The label line of every rules copy. */
export const AGENT_RULES_LABEL_LINE = 'dorkos-agent-rules/v1\n';

/** Every label line the home's key signs under, exactly. */
export const HOME_KEY_LABEL_LINES = [SESSION_RELAY_LABEL_LINE, AGENT_RULES_LABEL_LINE] as const;

/** One of {@link HOME_KEY_LABEL_LINES}. */
export type HomeKeyLabelLine = (typeof HOME_KEY_LABEL_LINES)[number];

/** Each label line's bytes (all ASCII), beside the line. */
const LABEL_BYTES = HOME_KEY_LABEL_LINES.map((label) => ({
  label,
  bytes: new TextEncoder().encode(label),
}));

/** The longest label line, in bytes: no first line past it is read. */
const LONGEST_LABEL_BYTES = Math.max(...LABEL_BYTES.map((l) => l.bytes.length));

/** The newline byte. */
const NEWLINE = 0x0a;

/**
 * The label line signed bytes start with, when it is exactly one on the list,
 * or `null`. Reads the raw bytes only: the first line, newline included, must
 * equal a listed line byte for byte, so neither a longer line that starts
 * with a label nor a label with no newline counts.
 *
 * @param data - The bytes to be signed or checked.
 */
export function homeKeyLabelLine(data: Uint8Array): HomeKeyLabelLine | null {
  const end = data.subarray(0, LONGEST_LABEL_BYTES).indexOf(NEWLINE);
  if (end < 0) return null;
  const line = data.subarray(0, end + 1);
  const found = LABEL_BYTES.find((l) => sameBytes(l.bytes, line));
  return found ? found.label : null;
}

/** Whether two byte strings are equal. */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/** A JSON value the canonical encoding takes. */
export type CanonicalValue =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue };

/** Encode one value canonically. Throws on anything JSON cannot say exactly. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('A rules copy cannot hold a number JSON cannot.');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const keys = Object.keys(value).sort();
    const fields = keys.map(
      (k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`
    );
    return `{${fields.join(',')}}`;
  }
  throw new Error('A rules copy holds JSON values only.');
}

/**
 * The exact bytes a rules copy is signed over: its label line, then its body
 * in canonical JSON.
 *
 * @param body - The copy's body.
 * @throws On a value JSON cannot say exactly (a non-finite number, a class
 *   instance, `undefined`).
 */
export function encodeRulesCopy(body: { readonly [key: string]: CanonicalValue }): Uint8Array {
  return new TextEncoder().encode(`${AGENT_RULES_LABEL_LINE}${canonicalJson(body)}`);
}

/** Why bytes are not a rules copy. */
export type RulesCopyRefusal =
  /** The first line is not the rules label line. Nothing past it was read. */
  | 'label'
  /** Not UTF-8, not JSON, not an object, or not in canonical form. */
  | 'encoding';

/**
 * Read a rules copy's bytes back. The label is checked on the raw bytes
 * before anything is parsed; then the body must encode back to exactly the
 * same bytes. Never throws.
 *
 * @param data - The bytes as received.
 * @returns The body, or why the bytes are refused.
 */
export function decodeRulesCopy(
  data: Uint8Array
):
  | { ok: true; body: { readonly [key: string]: CanonicalValue } }
  | { ok: false; reason: RulesCopyRefusal } {
  if (homeKeyLabelLine(data) !== AGENT_RULES_LABEL_LINE) return { ok: false, reason: 'label' };
  let body: unknown;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(
      data.subarray(AGENT_RULES_LABEL_LINE.length)
    );
    body = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'encoding' };
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, reason: 'encoding' };
  }
  const again = encodeRulesCopy(body as { [key: string]: CanonicalValue });
  if (!sameBytes(again, data)) {
    return { ok: false, reason: 'encoding' };
  }
  return { ok: true, body: body as { [key: string]: CanonicalValue } };
}
