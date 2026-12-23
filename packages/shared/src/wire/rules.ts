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
 * **The copy** ({@link RulesCopySchema}) is a strict envelope: what it is for
 * (`computerId`, the computer's pinned channel id; `agentId`; `runId`;
 * `sessionId`), its `version`, which only rises and rises with each renewal,
 * its life as `lifeMs` (never a wall-clock `notAfter`: the computer counts it
 * on its own steady clock from arrival), its `phase`, and the rules
 * themselves. A copy over {@link RULES_COPY_MAX_BYTES} is refused out loud at
 * both ends, never cut short.
 *
 * **The frames.** `rules.put` carries one signed copy for a run and is
 * answered with the version the computer now holds, its acknowledgement;
 * `rules.drop` ends a run's copy. A renewal is the same signed copy at a
 * higher version with a fresh life, in `computer.status`'s answer
 * (`wire/status.ts`).
 *
 * @module shared/wire/rules
 */
import { z } from 'zod';
import { AGENT_ID_PATTERN } from '../dork-ref.js';
import {
  RelayAgentIdSchema,
  RelayRequestIdSchema,
  RelaySessionIdSchema,
  RelaySignatureSchema,
  SESSION_RELAY_MAX_INNER_FRAME_BYTES,
  SESSION_RELAY_TRANSCRIPT_LABEL,
} from '../session-relay.js';
import { RelayLinkComputerIdSchema } from '../session-relay-link.js';
import { BackgroundWorkIdSchema } from './tools.js';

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
  /** Canonical, but not a {@link RulesCopySchema} (a missing or unknown field). */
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

// === The copy ===

/** The longest life a copy may have: 5 minutes, on the computer's steady clock. */
export const RULES_COPY_MAX_LIFE_MS = 300_000;

/** The most background items one copy may name: the run's registered work. */
export const RULES_COPY_MAX_BACKGROUND_WORK = 64;

/** A run, by its ULID (the rule of `RunIdSchema` in `turn-port.ts`). */
const RulesRunIdSchema = z.string().regex(AGENT_ID_PATTERN);

/**
 * The rules a copy carries, until step 6's C16 lands `TurnRulesSchema`, which
 * replaces this by one import. Strict and empty, so no field rides unchecked
 * in the meantime.
 */
export const RulesCopyRulesSchema = z.strictObject({});

/**
 * One rules copy's body, as signed (spec §5.6; the gate note §3 with `lifeMs`
 * for `notAfter` and the three background fields of §5.6). `phase:
 * 'background'` comes with the registered items and the time left until the
 * deadline; `phase: 'turn'` with neither.
 */
export const RulesCopySchema = z
  .strictObject({
    /** Rises with every new copy for the run, renewals included. */
    version: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    /** The computer it is for: its pinned channel id, never a host id. */
    computerId: RelayLinkComputerIdSchema,
    agentId: RelayAgentIdSchema,
    runId: RulesRunIdSchema,
    sessionId: RelaySessionIdSchema,
    /** How long it is good for, counted on the computer's steady clock from arrival. */
    lifeMs: z.number().int().min(1).max(RULES_COPY_MAX_LIFE_MS),
    phase: z.enum(['turn', 'background']),
    /** The registered items a background copy decides calls for. */
    backgroundWorkIds: z
      .array(BackgroundWorkIdSchema)
      .min(1)
      .max(RULES_COPY_MAX_BACKGROUND_WORK)
      .optional(),
    /** Milliseconds left until the deadline when signed. Shown, never relied on. */
    deadlineMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    rules: RulesCopyRulesSchema,
  })
  .refine(
    (copy) =>
      copy.phase === 'background'
        ? copy.backgroundWorkIds !== undefined && copy.deadlineMs !== undefined
        : copy.backgroundWorkIds === undefined && copy.deadlineMs === undefined,
    { message: 'Only a background copy names background work and a deadline.' }
  );

/** See {@link RulesCopySchema}. */
export type RulesCopy = z.infer<typeof RulesCopySchema>;

/**
 * The exact bytes a copy is signed over, or why it cannot be signed: it is not
 * a {@link RulesCopy}, or it is over {@link RULES_COPY_MAX_BYTES}. Never cut
 * short.
 *
 * @param copy - The copy's body.
 */
export function encodeRulesCopyBody(
  copy: RulesCopy
): { ok: true; bytes: Uint8Array } | { ok: false; reason: 'too_large' | 'shape' } {
  const parsed = RulesCopySchema.safeParse(copy);
  if (!parsed.success) return { ok: false, reason: 'shape' };
  const bytes = encodeRulesCopy(parsed.data as unknown as { [key: string]: CanonicalValue });
  return bytes.length > RULES_COPY_MAX_BYTES
    ? { ok: false, reason: 'too_large' }
    : { ok: true, bytes };
}

/**
 * Read a copy's bytes back into a {@link RulesCopy}: the label, then the cap,
 * then the canonical form, then the shape. Checks no signature. Never throws.
 *
 * @param data - The bytes as received.
 */
export function readRulesCopy(
  data: Uint8Array
): { ok: true; copy: RulesCopy } | { ok: false; reason: RulesCopyRefusal } {
  const decoded = decodeRulesCopy(data);
  if (!decoded.ok) return decoded;
  const parsed = RulesCopySchema.safeParse(decoded.body);
  return parsed.success ? { ok: true, copy: parsed.data } : { ok: false, reason: 'shape' };
}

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
 * The answer a rules request expects, checked, or `null` when it is not that
 * answer: a put's must name its run and the version of the copy it carried,
 * and a drop's its run. So an acknowledgement of another run, or of an older
 * copy, never stands for this one.
 *
 * @param request - The request it answers.
 * @param body - The `result` frame's body.
 */
export function parseRulesAnswer(
  request: RulesPut | RulesDrop,
  body: unknown
): RulesPutAnswer | RulesDropAnswer | null {
  if (request.op === 'rules.drop') {
    const parsed = RulesDropAnswerSchema.safeParse(body);
    return parsed.success && parsed.data.runId === request.runId ? parsed.data : null;
  }
  const parsed = RulesPutAnswerSchema.safeParse(body);
  if (!parsed.success || parsed.data.runId !== request.runId) return null;
  const sent = readRulesCopy(new TextEncoder().encode(request.copy));
  return sent.ok && sent.copy.version === parsed.data.version ? parsed.data : null;
}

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
