/**
 * `computer.status`: a computer's report of itself to its home (spec
 * `space-computer-contract` §4.4, §4.5 and §5.9, step W7, DOR-5288).
 *
 * The computer sends it as a call, first on every connection and then every
 * {@link COMPUTER_STATUS_INTERVAL_MS} (and, from step W15, at once when a run
 * starts or ends).
 * Each one the home's live connection receives renews the computer's presence
 * for {@link COMPUTER_PRESENCE_LEASE_MS}.
 *
 * **A field lives under the feature that brings it in.** The bare call names
 * nothing (feature `computer.status`). Under `computer.status.runs` it carries
 * {@link ComputerStatusRunsSchema}, and the home's answer carries
 * `earlierCalls`. Under `computer.status.refusals` (W6) it carries
 * {@link ComputerStatusRefusalsSchema}: how many times, since when, an address
 * the computer took for its home refused it, as a count and a time only. Later
 * fields come with their own features: the copies'
 * `renewals` with `rules.copy` (W10), the runner `leases` with `runner.lease`
 * (W18: the call names the leases the computer holds, the answer renews
 * them). So a feature, once agreed, never gains a field an older peer would
 * refuse.
 *
 * **A list cut short never reads as the whole list.** Each capped list either
 * cannot be cut (`held`, `chats` and `asks` are bounded by the turn limit,
 * `runtimes` by the runtimes a build has) or carries its own "more" mark:
 * `owed` names the oldest {@link COMPUTER_STATUS_MAX_OWED} runs with
 * `owedMore`, and `facts` the first {@link COMPUTER_STATUS_MAX_FACTS} agents
 * with `factsMore`. While a mark is set the home concludes nothing from a run
 * or an agent being absent.
 *
 * The status is a report: it grants nothing. Its boot (`bootId` and
 * `bootKey`) decides only which connection of a computer is the live one.
 *
 * @module shared/wire/status
 */
import { z } from 'zod';
import { AGENT_ID_PATTERN } from '../dork-ref.js';
import {
  RelayAgentIdSchema,
  RelayRequestIdSchema,
  RelaySessionIdSchema,
  type RelayError,
} from '../session-relay.js';
import { AGENT_COMPUTER_MAX_INFLIGHT_CALLS, AGENT_COMPUTER_MAX_TURNS } from './limits.js';
import { SignedRulesCopySchema } from './rules-signed.js';
import type { AgentComputerFeature } from './features.js';

/** How often a computer reports, while connected. */
export const COMPUTER_STATUS_INTERVAL_MS = 30_000;

/**
 * How long one status keeps a computer present: the silence timeout, so two
 * missed reports are forgiven and a third is not.
 */
export const COMPUTER_PRESENCE_LEASE_MS = 90_000;

/** Most runs `owed` names; the oldest first, with `owedMore` set when there are more. */
export const COMPUTER_STATUS_MAX_OWED = 512;

/** Most agents `facts` names; with `factsMore` set when there are more. */
export const COMPUTER_STATUS_MAX_FACTS = 256;

/** Most runtimes a status names. A build has a handful. */
export const COMPUTER_STATUS_MAX_RUNTIMES = 16;

/**
 * The feature that brings in the runner lease (spec §9, step W18): the
 * status's `leases`, the answer's `leases`, and a remove's `released`.
 */
export const RUNNER_LEASE_FEATURE = 'runner.lease' satisfies AgentComputerFeature;

/**
 * How long one renewal of a runner lease lasts, at most: the computer counts
 * it on its own clock from the moment it sent the status the renewal answers.
 */
export const RUNNER_LEASE_MAX_LIFE_MS = 300_000;

/**
 * Most runner leases one computer holds, and so one status or answer names:
 * a home places no more agents than this on one computer.
 */
export const RUNNER_LEASE_MAX_AGENTS = 256;

/** Most chats one ended-lease report counts; more read as this many. */
export const RUNNER_LEASE_MAX_ENDED_COUNT = 1_000_000;

/** A ULID, as a computer's boot and a run are named. */
const UlidSchema = z.string().regex(AGENT_ID_PATTERN);

/** A runtime's type on a computer, such as `claude-code`: what its status and its reads name. */
export const RuntimeTypeSchema = z
  .string()
  .min(1)
  .max(32)
  .regex(/^[a-z0-9][a-z0-9-]*$/);

/** A folder on the computer, as the computer names it. */
export const ComputerPathSchema = z.string().min(1).max(1_024);

/**
 * What a computer reports under `computer.status.runs` (§5.9). Today
 * `bootId`, `runtimes` and `facts` (W11) have sources; each other list stays
 * empty until the step that builds its source (W14, W15).
 */
export const ComputerStatusRunsSchema = z
  .strictObject({
    /** A ULID made each time the computer's process starts. */
    bootId: UlidSchema,
    /**
     * 32 random bytes, base64url, made with `bootId` and kept only in the
     * computer's memory, never on disk. A reconnect of the same boot names
     * the same key. The home keeps only its digest, in memory.
     */
    bootKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    /** Each run it holds: accepted in this boot, its `ended` fact not yet acknowledged. */
    held: z
      .array(z.strictObject({ runId: UlidSchema, rulesVersion: z.number().int().min(0) }))
      .max(AGENT_COMPUTER_MAX_TURNS),
    /** Runs, of this boot or an earlier one, with a fact still in its outbox; oldest first. */
    owed: z.array(UlidSchema).max(COMPUTER_STATUS_MAX_OWED),
    /** More runs are owed than `owed` names. */
    owedMore: z.boolean(),
    /** Its live chats and where each works, for ending them by folder. */
    chats: z
      .array(
        z.strictObject({
          sessionId: RelaySessionIdSchema,
          runtimeType: RuntimeTypeSchema,
          cwd: ComputerPathSchema,
        })
      )
      .max(AGENT_COMPUTER_MAX_TURNS),
    /** The facts version it holds for each agent synced to it. */
    facts: z
      .array(z.strictObject({ agentId: RelayAgentIdSchema, version: z.number().int().min(0) }))
      .max(COMPUTER_STATUS_MAX_FACTS),
    /** More agents are synced than `facts` names. */
    factsMore: z.boolean(),
    /** Its pending native asks, each under a held run. */
    asks: z
      .array(z.strictObject({ runId: UlidSchema, askId: RelayRequestIdSchema }))
      .max(AGENT_COMPUTER_MAX_TURNS),
    /** The runtimes it runs. */
    runtimes: z
      .array(z.strictObject({ type: RuntimeTypeSchema }))
      .max(COMPUTER_STATUS_MAX_RUNTIMES),
    /** Whether its outbox is full, so its runs wait (§7.2). */
    outboxFull: z.boolean(),
  })
  .refine((runs) => !runs.owedMore || runs.owed.length === COMPUTER_STATUS_MAX_OWED, {
    message: 'Only a full list of owed runs can say there are more',
  })
  .refine((runs) => !runs.factsMore || runs.facts.length === COMPUTER_STATUS_MAX_FACTS, {
    message: 'Only a full list of facts can say there are more',
  });

/** See {@link ComputerStatusRunsSchema}. */
export type ComputerStatusRuns = z.infer<typeof ComputerStatusRunsSchema>;

/** Most refusals one report counts; a longer run reads as this many. */
export const COMPUTER_STATUS_MAX_REFUSALS = 1_000_000;

/**
 * What a computer reports under `computer.status.refusals` (step W6): a run of
 * refusals from an address it took for its home (the home did not know it, or
 * could not prove it was the home), counted since the first. A count and a
 * time, never words from anywhere: the home keeps it as one event on the
 * computer's record, which the person who linked it reads.
 */
export const ComputerStatusRefusalsSchema = z.strictObject({
  /** How many dials were refused. */
  count: z.number().int().min(1).max(COMPUTER_STATUS_MAX_REFUSALS),
  /** When the first of them was, on the computer's clock (ISO 8601). */
  since: z.string().datetime(),
});

/** See {@link ComputerStatusRefusalsSchema}. */
export type ComputerStatusRefusals = z.infer<typeof ComputerStatusRefusalsSchema>;

/**
 * Why a computer ended a lease by itself: its time ran out, the computer had slept, or its clock
 * could not be read.
 */
export const RunnerLeaseEndReasonSchema = z.enum(['lapsed', 'slept', 'clock-unreadable']);

/** See {@link RunnerLeaseEndReasonSchema}. */
export type RunnerLeaseEndReason = z.infer<typeof RunnerLeaseEndReasonSchema>;

/**
 * Work a computer stopped because a runner lease ended there: why, how many
 * chats, and since when on the computer's clock. Kept as one event on the
 * computer's record; it changes no run.
 */
export const RunnerLeaseEndedSchema = z.strictObject({
  why: RunnerLeaseEndReasonSchema,
  chats: z.number().int().min(1).max(RUNNER_LEASE_MAX_ENDED_COUNT),
  since: z.string().datetime(),
});

/** See {@link RunnerLeaseEndedSchema}. */
export type RunnerLeaseEnded = z.infer<typeof RunnerLeaseEndedSchema>;

/**
 * What a computer reports under `runner.lease` (step W18): the agents whose
 * runner lease it holds now, by its own clock. A report, never a claim the
 * home acts on by itself: the home counts a lease only for an agent it placed
 * there and granted. `more` only on a full list. `ended`, when there is any:
 * the work it stopped at a lease's end since the home last took a report.
 */
export const ComputerStatusLeasesSchema = z
  .strictObject({
    held: z.array(RelayAgentIdSchema).max(RUNNER_LEASE_MAX_AGENTS),
    more: z.boolean(),
    ended: z
      .array(RunnerLeaseEndedSchema)
      .max(RunnerLeaseEndReasonSchema.options.length)
      .optional(),
  })
  .refine((leases) => !leases.more || leases.held.length === RUNNER_LEASE_MAX_AGENTS, {
    message: 'Only a full list of leases can say there are more',
  });

/** See {@link ComputerStatusLeasesSchema}. */
export type ComputerStatusLeases = z.infer<typeof ComputerStatusLeasesSchema>;

/**
 * The `computer.status` call: bare, with its runs under
 * `computer.status.runs`, with a run of refusals under
 * `computer.status.refusals`, and with its leases under `runner.lease`.
 */
export const ComputerStatusCallSchema = z.strictObject({
  op: z.literal('computer.status'),
  runs: ComputerStatusRunsSchema.optional(),
  refusals: ComputerStatusRefusalsSchema.optional(),
  leases: ComputerStatusLeasesSchema.optional(),
});

/** See {@link ComputerStatusCallSchema}. */
export type ComputerStatusCall = z.infer<typeof ComputerStatusCallSchema>;

/**
 * The most renewals one answer carries. Each copy is at most 12 KiB and at
 * most doubles when escaped into JSON, so 24 fit one body with room to spare;
 * a run left out is renewed at the next status, well inside a copy's life.
 */
export const COMPUTER_STATUS_MAX_RENEWALS = 24;

/**
 * One runner lease the home renews in its answer: the agent, and how long it
 * lasts from the moment the computer sent the status this answers.
 */
export const RunnerLeaseGrantSchema = z.strictObject({
  agentId: RelayAgentIdSchema,
  lifeMs: z.number().int().min(1).max(RUNNER_LEASE_MAX_LIFE_MS),
});

/** See {@link RunnerLeaseGrantSchema}. */
export type RunnerLeaseGrant = z.infer<typeof RunnerLeaseGrantSchema>;

/**
 * The home's answer. Under `computer.status.runs` it carries `earlierCalls`:
 * how many of this computer's calls the home is still working on that this
 * connection did not send, so a computer that redialled leaves room for them.
 * Under `rules.copy` it carries `renewals`: new signed copies, each at a higher
 * version with a fresh life. Under `runner.lease` it carries `leases`: the
 * runner leases renewed ({@link statusAnswerFieldOutsideAgreed}).
 */
export const ComputerStatusAnswerSchema = z.strictObject({
  ok: z.literal(true),
  earlierCalls: z.number().int().min(0).max(AGENT_COMPUTER_MAX_INFLIGHT_CALLS).optional(),
  renewals: z.array(SignedRulesCopySchema).max(COMPUTER_STATUS_MAX_RENEWALS).optional(),
  leases: z.array(RunnerLeaseGrantSchema).max(RUNNER_LEASE_MAX_AGENTS).optional(),
});

/** See {@link ComputerStatusAnswerSchema}. */
export type ComputerStatusAnswer = z.infer<typeof ComputerStatusAnswerSchema>;

/**
 * The feature an answer carries a field of without both sides agreeing it, or
 * `null`. `renewals` rides only under `rules.copy`, `leases` only under
 * `runner.lease`; a computer refuses an answer this names, like any frame
 * outside the agreed set.
 *
 * @param answer - The parsed answer.
 * @param agreed - The features both sides named.
 */
export function statusAnswerFieldOutsideAgreed(
  answer: ComputerStatusAnswer,
  agreed: readonly string[]
): 'rules.copy' | 'runner.lease' | null {
  if (answer.renewals !== undefined && !agreed.includes('rules.copy')) return 'rules.copy';
  if (answer.leases !== undefined && !agreed.includes(RUNNER_LEASE_FEATURE)) {
    return RUNNER_LEASE_FEATURE;
  }
  return null;
}

/**
 * The home's refusal of a status it will not take: from a second copy of a
 * computer while the live one is heard, or one whose `bootId` is missing or
 * changed. Fixed: it says nothing about the live copy. The connection closes
 * after it.
 */
export const COMPUTER_STATUS_REFUSED: RelayError = {
  status: 409,
  code: 'conflict',
  message: 'Another copy of this computer is connected to its home.',
};
