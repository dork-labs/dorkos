/**
 * Pause, resume and the config notice on the wire (spec
 * `space-computer-contract` §5.8; step W19). All three go home → computer on
 * the control lane.
 *
 * - `agent.pause { agentId }` and `agent.resume { agentId }` reach the
 *   computer face's `pause` and `resume`. The answer `{ agentId, paused }` is
 *   the acknowledgement a stricter change needs (§5.6). Sent again after a
 *   drop, a pause is applied once: the computer's pause set is keyed by agent.
 * - `config.changed { version, homeBootId, view }` carries the only config a
 *   computer may read: {@link ComputerConfigViewSchema}. The home's version is
 *   `max(last + 1, Date.now())`, and `homeBootId` names the home's process.
 *   The computer applies a view only when its version is higher than the last
 *   it applied, or its home boot is new; never merely because it differs, so a
 *   late older view never undoes a newer one, and a resend is applied once.
 *
 * **The view is an allowlist** (proof O16). Every level is strict, every
 * string is bounded, and no node is a record, `any` or `unknown`, so no field
 * can carry a credential, a sign-in, a key, a relay secret or a way in
 * (`providers`, `auth`, `sessionRelay`, `remoteAccess`, `network`). Claude
 * accounts cross as references only: an id and a label, never a folder.
 * {@link computerConfigViewOf} picks fields one by one; it never copies a
 * section and deletes from it.
 *
 * @module shared/wire/pause-config
 */
import { z } from 'zod';
import { EFFORT_LEVELS } from '../constants.js';
import { AGENT_ID_PATTERN } from '../dork-ref.js';
import { RelayAgentIdSchema, RelayRequestIdSchema } from '../session-relay.js';

// === Pause and resume ===

/**
 * `agent.pause { agentId, orderId }` or `agent.resume { agentId, orderId }`.
 * `orderId` is a ULID the home mints from a monotonic factory for each new
 * pause or resume, and keeps when it sends the same one again after a drop.
 * Within one home process the computer applies one only when its `orderId` is later than the last it
 * applied for that agent, so a late or replayed resume never undoes a newer
 * pause (Security, W19 condition 8).
 */
export const AgentPauseRequestSchema = z.strictObject({
  op: z.enum(['agent.pause', 'agent.resume']),
  agentId: RelayAgentIdSchema,
  orderId: z.string().regex(AGENT_ID_PATTERN),
  /** A ULID the home mints once per process: orders compare only within one. */
  homeBootId: z.string().regex(AGENT_ID_PATTERN),
});

/** See {@link AgentPauseRequestSchema}. */
export type AgentPauseRequest = z.infer<typeof AgentPauseRequestSchema>;

/** The computer's acknowledgement: the agent, and whether its set now holds it paused. */
export const AgentPauseAnswerSchema = z.strictObject({
  agentId: RelayAgentIdSchema,
  paused: z.boolean(),
});

/** See {@link AgentPauseAnswerSchema}. */
export type AgentPauseAnswer = z.infer<typeof AgentPauseAnswerSchema>;

// === The config view ===

/** Most Claude accounts one view names. */
export const COMPUTER_CONFIG_MAX_ACCOUNTS = 32;

const ShortTextSchema = z.string().min(1).max(200);
/** A name a person gave an account: free text, shown only on the owner's own computers. */
const LabelSchema = z.string().min(1).max(120);
const TrustStopSchema = z.enum(['ask', 'act', 'autonomy']).nullable();
const EffortSchema = z.enum(EFFORT_LEVELS).nullable();
const ModelSchema = ShortTextSchema.nullable();
/** An account's id, as an agent's manifest names it: a reference, never a folder. */
const AccountIdSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

/** One Claude account, as a reference: its id and the name a person gave it. */
const ComputerConfigAccountSchema = z.strictObject({
  id: AccountIdSchema,
  label: LabelSchema.nullable(),
});

/**
 * The config a computer may read (§5.8): the runtimes' defaults, and Claude's
 * accounts as references. Applied over the computer's own config file.
 */
export const ComputerConfigViewSchema = z.strictObject({
  runtimes: z.strictObject({
    default: ShortTextSchema,
    defaultTrustStop: TrustStopSchema,
    maxAgentChats: z.number().int().min(1).max(64),
    claudeCode: z.strictObject({
      defaultModel: ModelSchema,
      defaultEffort: EffortSchema,
      defaultTrustStop: TrustStopSchema,
      defaultAccount: AccountIdSchema.nullable(),
      accounts: z.array(ComputerConfigAccountSchema).max(COMPUTER_CONFIG_MAX_ACCOUNTS),
    }),
    codex: z.strictObject({
      enabled: z.boolean(),
      defaultModel: ModelSchema,
      defaultEffort: EffortSchema,
      defaultTrustStop: TrustStopSchema,
    }),
  }),
});

/** See {@link ComputerConfigViewSchema}. */
export type ComputerConfigView = z.infer<typeof ComputerConfigViewSchema>;

/** The parts of the home's config the view is picked from. Anything else is never read. */
export interface ComputerConfigSource {
  readonly runtimes: {
    readonly default: string;
    readonly defaultTrustStop: 'ask' | 'act' | 'autonomy' | null;
    readonly maxAgentChats: number;
    readonly claudeCode: {
      readonly defaultModel: string | null;
      readonly defaultEffort: (typeof EFFORT_LEVELS)[number] | null;
      readonly defaultTrustStop: 'ask' | 'act' | 'autonomy' | null;
      readonly defaultAccount: string | null;
      readonly accounts: readonly { readonly id: string; readonly label: string | null }[];
    };
    readonly codex: {
      readonly enabled: boolean;
      readonly defaultModel: string | null;
      readonly defaultEffort: (typeof EFFORT_LEVELS)[number] | null;
      readonly defaultTrustStop: 'ask' | 'act' | 'autonomy' | null;
    };
  };
}

/** The value when it fits the schema, else `null`: a name too long or an odd id is left out, not sent. */
function fits(schema: z.ZodString, value: string | null): string | null {
  return value !== null && schema.safeParse(value).success ? value : null;
}

/**
 * Build the view from the home's config, one allowlisted field at a time, or
 * `null` when what it picked does not fit the view.
 *
 * @param config - The home's config.
 */
export function computerConfigViewOf(config: ComputerConfigSource): ComputerConfigView | null {
  const { runtimes } = config;
  const claude = runtimes.claudeCode;
  const codex = runtimes.codex;
  // Each row picked field by field; a row whose id is not a reference is left out, never trimmed.
  const accounts = claude.accounts
    .filter((account) => fits(AccountIdSchema, account.id) !== null)
    .slice(0, COMPUTER_CONFIG_MAX_ACCOUNTS)
    .map((account) => ({ id: account.id, label: fits(LabelSchema, account.label) }));
  // Only an id one of those rows has: an older default can hold a folder.
  const defaultAccount = accounts.some((account) => account.id === claude.defaultAccount)
    ? claude.defaultAccount
    : null;
  const view = ComputerConfigViewSchema.safeParse({
    runtimes: {
      default: runtimes.default,
      defaultTrustStop: runtimes.defaultTrustStop,
      maxAgentChats: runtimes.maxAgentChats,
      claudeCode: {
        defaultModel: fits(ShortTextSchema, claude.defaultModel),
        defaultEffort: claude.defaultEffort,
        defaultTrustStop: claude.defaultTrustStop,
        defaultAccount,
        accounts,
      },
      codex: {
        enabled: codex.enabled,
        defaultModel: fits(ShortTextSchema, codex.defaultModel),
        defaultEffort: codex.defaultEffort,
        defaultTrustStop: codex.defaultTrustStop,
      },
    },
  });
  return view.success ? view.data : null;
}

// === The config notice ===

/** `config.changed { version, homeBootId, view }`. */
export const ConfigChangedRequestSchema = z.strictObject({
  op: z.literal('config.changed'),
  version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  /** A ULID the home mints once per process. */
  homeBootId: z.string().regex(AGENT_ID_PATTERN),
  view: ComputerConfigViewSchema,
});

/** See {@link ConfigChangedRequestSchema}. */
export type ConfigChangedRequest = z.infer<typeof ConfigChangedRequestSchema>;

/** The computer's answer: the version it applied. */
export const ConfigChangedAnswerSchema = z.strictObject({
  version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

// === Frames ===

/** One of the three, as the home sends it. */
export type PauseConfigRequest = AgentPauseRequest | ConfigChangedRequest;

/** An `agent.pause`, `agent.resume` or `config.changed` inside a request frame. */
export const PauseConfigFrameSchema = z.strictObject({
  type: z.literal('request'),
  id: RelayRequestIdSchema,
  request: z.union([AgentPauseRequestSchema, ConfigChangedRequestSchema]),
});

/** See {@link PauseConfigFrameSchema}. */
export type PauseConfigFrame = z.infer<typeof PauseConfigFrameSchema>;

/**
 * Encode one frame, checked against the schema the computer decodes with, or
 * `null` when it cannot go out.
 *
 * @param id - The request id.
 * @param request - The request.
 */
export function encodePauseConfigFrame(id: string, request: PauseConfigRequest): string | null {
  const parsed = PauseConfigFrameSchema.safeParse({ type: 'request', id, request });
  return parsed.success ? JSON.stringify(parsed.data) : null;
}

/**
 * The computer's answer to a pause or resume, or `null` when it is not one:
 * an answer naming another agent, or the wrong state, is not one.
 *
 * @param request - What was sent.
 */
export function parseAgentPauseAnswer(
  request: AgentPauseRequest
): (body: unknown) => AgentPauseAnswer | null {
  return (body) => {
    const answer = AgentPauseAnswerSchema.safeParse(body);
    if (!answer.success || answer.data.agentId !== request.agentId) return null;
    return answer.data.paused === (request.op === 'agent.pause') ? answer.data : null;
  };
}

/**
 * The computer's answer to a config notice, or `null` when it names another version.
 *
 * @param request - What was sent.
 */
export function parseConfigChangedAnswer(
  request: ConfigChangedRequest
): (body: unknown) => { version: number } | null {
  return (body) => {
    const answer = ConfigChangedAnswerSchema.safeParse(body);
    return answer.success && answer.data.version === request.version ? answer.data : null;
  };
}
