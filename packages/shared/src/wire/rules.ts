/**
 * The rules copy itself (spec `space-computer-contract` §5.6, step W10,
 * DOR-5166): the strict envelope a home signs for one run, the rules it
 * carries, and the checks on its bytes and its acknowledgement. The labels,
 * canonical encoding and frames are in `rules-signed.ts`, re-exported here;
 * they stay apart so the frame and status schemas never import the rules
 * object (`turn-rules.ts` reaches the turn port, which reaches them).
 *
 * **The copy** ({@link RulesCopySchema}) is a strict envelope: what it is for
 * (`computerId`, the computer's pinned channel id; `agentId`; `runId`;
 * `sessionId`), its `version`, which only rises and rises with each renewal,
 * its life as `lifeMs` (never a wall-clock `notAfter`: the computer counts it
 * on its own steady clock from arrival), its `phase`, and the rules
 * themselves. A copy over {@link RULES_COPY_MAX_BYTES} is refused out loud at
 * both ends, never cut short.
 *
 * @module shared/wire/rules
 */
import { z } from 'zod';
import { RelayAgentIdSchema, RelaySessionIdSchema } from '../session-relay.js';
import { RelayLinkComputerIdSchema } from '../session-relay-link.js';
import { TurnPermissionCeilingSchema } from '../turn-port.js';
import { TurnRulesSchema } from '../turn-rules.js';
import {
  RULES_COPY_MAX_BYTES,
  RulesDropAnswerSchema,
  RulesPutAnswerSchema,
  RulesRunIdSchema,
  decodeRulesCopy,
  encodeRulesCopy,
  type CanonicalValue,
  type RulesCopyRefusal,
  type RulesDrop,
  type RulesDropAnswer,
  type RulesPut,
  type RulesPutAnswer,
} from './rules-signed.js';
import { BackgroundWorkIdSchema } from './tools.js';

export * from './rules-signed.js';

// === The copy ===

/** The longest life a copy may have: 5 minutes, on the computer's steady clock. */
export const RULES_COPY_MAX_LIFE_MS = 300_000;

/** The most background items one copy may name: the run's registered work. */
export const RULES_COPY_MAX_BACKGROUND_WORK = 64;

/**
 * The rules a copy carries: the turn's rules object (`TurnRulesSchema`) less
 * what the envelope says once for the whole copy. The label is the signed
 * bytes' first line, `version`, `computerId`, `runId` and `sessionId` are the
 * envelope's own fields, and `notAfter` never travels: a wall-clock time would
 * mean trusting two clocks, so the envelope carries `lifeMs` instead. Strict,
 * so no field rides unchecked.
 *
 * `level` is never empty here. On one computer an empty level means the chat's
 * stored mode already holds the turn; the other computer has its own stored mode,
 * which may be looser. So neither end signs or takes a copy without a level.
 */
export const RulesCopyRulesSchema = TurnRulesSchema.omit({
  label: true,
  version: true,
  computerId: true,
  runId: true,
  sessionId: true,
  notAfter: true,
})
  .extend({ level: TurnPermissionCeilingSchema })
  .strict();

/** See {@link RulesCopyRulesSchema}. */
export type RulesCopyRules = z.infer<typeof RulesCopyRulesSchema>;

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
