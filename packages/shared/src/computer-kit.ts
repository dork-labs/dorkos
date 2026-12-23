/**
 * The computer tools kit's call: what the home hands a kit tool's handler, and
 * what the handler answers (spec `computer-side-starts-alone` §5.9, step C15).
 *
 * A kit tool is listed and gated on the home (the space side) and runs on the
 * computer. The home calls it back with a {@link KitCallContext}: who is
 * calling, from which chat and run, and the facts the home vouches for about
 * the caller. The computer answers with a {@link KitOutcome}, the same shape a
 * `tools.call` answer has on the wire, so a Mac's in-process call and a later
 * reverse call to an agent computer carry the same data.
 *
 * Every value here is plain data: no identity token, no session object, no
 * function. A handler reads the caller only from these facts, never from a
 * reader of its own on the space side.
 *
 * @module shared/computer-kit
 */
import { z } from 'zod';
import { RelayAgentIdSchema } from './session-relay.js';
import { RelayToolCallAnswerSchema } from './session-relay-agent-computer.js';
import { RunIdSchema } from './turn-port.js';

/**
 * What the home vouches for about the caller of one kit call, read by the home
 * with its own readers before the call leaves it.
 *
 * - `agentPath`: the calling agent's folder, only when the caller is an agent
 *   whose identity is live (a revoked or expired one gets none, so a handler
 *   that acts as the agent refuses, as it does today).
 * - `agentName`: that agent's display name, beside `agentPath`.
 * - `cwd`: the calling chat's working folder, when the surface has one.
 */
export const KitCallerFactsSchema = z.strictObject({
  agentPath: z.string().min(1).max(4_096).optional(),
  agentName: z.string().min(1).max(200).optional(),
  cwd: z.string().min(1).max(4_096).optional(),
});

/** See {@link KitCallerFactsSchema}. */
export type KitCallerFacts = z.infer<typeof KitCallerFactsSchema>;

/**
 * One kit call's context. `agentId` and `sessionId` are absent when the call
 * came from no agent or no chat (a person, or the external `/mcp` server,
 * whose calls stay on the home); `runId` is named when the transport knows
 * the turn the call belongs to.
 */
export const KitCallContextSchema = z.strictObject({
  agentId: RelayAgentIdSchema.optional(),
  sessionId: z.string().min(1).max(200).optional(),
  runId: RunIdSchema.optional(),
  callerFacts: KitCallerFactsSchema,
});

/** See {@link KitCallContextSchema}. */
export type KitCallContext = z.infer<typeof KitCallContextSchema>;

/**
 * A kit tool's answer: the wire's `tools.call` answer. `ok: true` carries the
 * handler's whole output (the home filters what the caller may see) and any
 * pictures; `ok: false` carries the tool's own code and its error text.
 */
export const KitOutcomeSchema = RelayToolCallAnswerSchema;

/** See {@link KitOutcomeSchema}. */
export type KitOutcome = z.infer<typeof KitOutcomeSchema>;

/**
 * What a computer read when it probed one Claude account (the `accounts_probe`
 * kit read): plain readings, never written there. The home writes `ok`
 * readings to its usage store from this outcome.
 */
export const AccountProbeReadingSchema = z.discriminatedUnion('probe', [
  z.strictObject({
    probe: z.literal('ok'),
    observations: z.array(z.looseObject({ key: z.string().min(1) })).min(1),
    subscriptionType: z.string().nullable(),
    startedAt: z.number().int().nonnegative(),
  }),
  z.strictObject({ probe: z.literal('unavailable') }),
  z.strictObject({ probe: z.literal('failed'), reason: z.string().min(1).max(200) }),
]);

/** See {@link AccountProbeReadingSchema}. */
export type AccountProbeReading = z.infer<typeof AccountProbeReadingSchema>;

/** What a computer read when it counted the chats in one folder (the `get_session_count` kit read). */
export const ChatCountReadingSchema = z.strictObject({
  runtimes: z.array(
    z.strictObject({
      runtime: z.string().min(1),
      count: z.number().int().nonnegative(),
      complete: z.boolean(),
    })
  ),
  backgroundWork: z.number().int().nonnegative(),
});

/** See {@link ChatCountReadingSchema}. */
export type ChatCountReading = z.infer<typeof ChatCountReadingSchema>;

/** The computer-side kit reads, by their capabilities' ids, which the home calls them by. */
export const KIT_READ_IDS = {
  chatCount: 'operator.count_agent_chats',
  accountProbe: 'runtimes.probe_account_usage',
} as const;
