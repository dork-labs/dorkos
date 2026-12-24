/**
 * The rules copy's signing labels, its canonical bytes and its frames: the
 * half that never reads the rules themselves, so the frame and status schemas
 * can hold a signed copy without importing the rules object (spec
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
 * **The frames.** `rules.put` carries one signed copy for a run and is
 * answered with the version the computer now holds, its acknowledgement;
 * `rules.drop` ends a run's copy. A renewal is the same signed copy at a
 * higher version with a fresh life, in `computer.status`'s answer
 * (`wire/status.ts`).
 *
 * @module shared/wire/rules-signed
 */
import { z } from 'zod';
import { AGENT_ID_PATTERN } from '../dork-ref.js';
import {
  RelayRequestIdSchema,
  RelaySignatureSchema,
  SESSION_RELAY_MAX_INNER_FRAME_BYTES,
  SESSION_RELAY_TRANSCRIPT_LABEL,
} from '../session-relay.js';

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

/**
 * The most bytes one signed copy may be, label line included: 12 KiB. Far
 * more than any real set of rules; a copy over it is refused, never cut short.
 */
export const RULES_COPY_MAX_BYTES = 12 * 1024;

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
    const fields = keys
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`);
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
  /** Over {@link RULES_COPY_MAX_BYTES}. Nothing past the label was read. */
  | 'too_large'
  /** Not UTF-8, not JSON, not an object, or not in canonical form. */
  | 'encoding'
  /** Canonical, but not a rules copy (a missing or unknown field; `rules.ts`). */
  | 'shape';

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
  if (data.length > RULES_COPY_MAX_BYTES) return { ok: false, reason: 'too_large' };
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

/** A run, by its ULID (the rule of `RunIdSchema` in `turn-port.ts`). */
export const RulesRunIdSchema = z.string().regex(AGENT_ID_PATTERN);

// === The frames ===

/**
 * One signed copy on the wire: the exact signed text (label line and
 * canonical JSON) and the home key's signature over its UTF-8 bytes.
 */
export const SignedRulesCopySchema = z.strictObject({
  runId: RulesRunIdSchema,
  copy: z
    .string()
    .max(RULES_COPY_MAX_BYTES)
    .refine((text) => new TextEncoder().encode(text).length <= RULES_COPY_MAX_BYTES, {
      message: 'The rules copy is too large.',
    }),
  signature: RelaySignatureSchema,
});

/** See {@link SignedRulesCopySchema}. */
export type SignedRulesCopy = z.infer<typeof SignedRulesCopySchema>;

/** `rules.put`: a run's copy, before its start and on every change. */
export const RulesPutSchema = z.strictObject({
  op: z.literal('rules.put'),
  ...SignedRulesCopySchema.shape,
});

/** See {@link RulesPutSchema}. */
export type RulesPut = z.infer<typeof RulesPutSchema>;

/** The answer to `rules.put`, the computer's acknowledgement: the version it now holds. */
export const RulesPutAnswerSchema = z.strictObject({
  runId: RulesRunIdSchema,
  version: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
});

/** `rules.drop`: the end of a run's copy. The computer deletes it. */
export const RulesDropSchema = z.strictObject({
  op: z.literal('rules.drop'),
  runId: RulesRunIdSchema,
});

/** See {@link RulesDropSchema}. */
export type RulesDrop = z.infer<typeof RulesDropSchema>;

/** The answer to `rules.drop`. */
export const RulesDropAnswerSchema = z.strictObject({ runId: RulesRunIdSchema });

/** A `rules.put` or `rules.drop` inside a request frame, as the home sends it. */
export const RulesRequestFrameSchema = z.strictObject({
  type: z.literal('request'),
  id: RelayRequestIdSchema,
  request: z.discriminatedUnion('op', [RulesPutSchema, RulesDropSchema]),
});

/** See {@link RulesRequestFrameSchema}. */
export type RulesRequestFrame = z.infer<typeof RulesRequestFrameSchema>;

/** The answer to a `rules.put`. */
export type RulesPutAnswer = z.infer<typeof RulesPutAnswerSchema>;

/** The answer to a `rules.drop`. */
export type RulesDropAnswer = z.infer<typeof RulesDropAnswerSchema>;

/**
 * Encode one rules request's frame, checked against the schema the computer
 * decodes with and the inner frame cap, or `null` when it cannot go out.
 *
 * @param id - The request id.
 * @param request - The put or the drop.
 */
export function encodeRulesFrame(id: string, request: RulesPut | RulesDrop): string | null {
  const parsed = RulesRequestFrameSchema.safeParse({ type: 'request', id, request });
  if (!parsed.success) return null;
  const text = JSON.stringify(parsed.data);
  return new TextEncoder().encode(text).length <= SESSION_RELAY_MAX_INNER_FRAME_BYTES ? text : null;
}
