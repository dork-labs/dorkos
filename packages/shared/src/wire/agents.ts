/**
 * `agents.sync`: an agent's facts, from its home to the computer it runs on,
 * and their removal (spec `space-computer-contract` §5, §5.5 and §9, step W11,
 * DOR-5290).
 *
 * **The put** travels only with both `agents.sync` and `agents.sync.facts`
 * agreed. It carries a `factsVersion` that only rises, the agent's `authorId`
 * in rooms, and an allow list of the agent's facts: who it is and how it
 * shows ({@link AgentsSyncManifestSchema}), its identity files, and references
 * to packages its home installed and approved. Nothing else crosses: no
 * permission, account, server, schedule, connection, level or secret, and
 * never the home's own folders. Both ends hold to the same strict schema, so a
 * field outside the allow list is refused by the home before it is sent and by
 * the computer on receipt ({@link AGENTS_SYNC_NEVER_FIELDS} names the ones
 * that matter most). The computer keeps a read-only copy and never reads it to
 * decide what an agent may do.
 *
 * **The answer** names the folders the computer chose for the agent under its
 * own data folder: `homePath` and `deskPath`. Under the optional
 * `agents.sync.launch` (W11 PR2) it also says which runtime would run the
 * agent there, or that none could ({@link AgentsSyncLaunchSchema}); without
 * that feature agreed the field never crosses. **The remove** is the strict
 * `{ op, agentId, remove: true }` of `session-relay-agent-computer.ts`, answered
 * with `{ agentId }`; it forgets the copy and the paths, and neither stops a
 * run nor deletes a folder.
 *
 * The home never sends a put without facts, and sends nothing to a computer
 * that did not agree `agents.sync.facts`. A put the home cannot carry is never
 * sent ({@link AGENTS_SYNC_SKIP_REASONS}); a computer that cannot keep its copy
 * answers with the one fixed {@link AGENTS_SYNC_SAVE_FAILED}, which is no
 * protocol refusal.
 *
 * @module shared/wire/agents
 */
import { z } from 'zod';
import { jsonByteLength } from '../bounded-json.js';
import { EFFORT_LEVELS } from '../constants.js';
import {
  RelayAgentIdSchema,
  RelayRequestIdSchema,
  SESSION_RELAY_MAX_INNER_FRAME_BYTES,
  type RelayError,
} from '../session-relay.js';
import {
  AGENT_COMPUTER_MAX_BODY_BYTES,
  AGENT_COMPUTER_MAX_IDENTITY_FILES,
  AGENT_COMPUTER_MAX_MANIFEST_BYTES,
  AGENT_COMPUTER_MAX_PACKAGES,
  AgentsSyncRemoveSchema,
  IdentityFileTextSchema,
} from '../session-relay-agent-computer.js';
import type { AgentComputerFeature } from './features.js';
import { ComputerPathSchema, RUNNER_LEASE_FEATURE, RuntimeTypeSchema } from './status.js';

export { AgentsSyncRemoveSchema };

/** The features a computer serves and a home names for agent facts. */
export const AGENTS_SYNC_FEATURES = [
  'agents.sync',
  'agents.sync.facts',
] as const satisfies readonly AgentComputerFeature[];

/** Most syncs a home has in flight with one computer; one per agent at a time. */
export const AGENTS_SYNC_MAX_IN_FLIGHT = 4;

/**
 * The identity files a put may carry: the ones the home reads for an agent's
 * facts (`agent-identity/facts`), and no other name.
 */
export const AGENTS_SYNC_IDENTITY_FILES = ['SOUL.md', 'NOPE.md'] as const;

/** One of {@link AGENTS_SYNC_IDENTITY_FILES}. */
export type AgentsSyncIdentityFile = (typeof AGENTS_SYNC_IDENTITY_FILES)[number];

/** Most characters of an agent's `authorId`. */
export const AGENTS_SYNC_MAX_AUTHOR_ID_CHARS = 128;

/**
 * Fields an agent's `agent.json` may hold that never cross, whatever a later
 * build adds: what an agent may do, whose account it bills, what it reaches,
 * who it answers to, and the home's own folders. The schema is an allow list,
 * so these are refused with every other unnamed field; they are named here so
 * a test can hold each one to it.
 */
export const AGENTS_SYNC_NEVER_FIELDS = [
  'permissions',
  'account',
  'mcpServers',
  'reportsTo',
  'createdBy',
  'boundaries',
  'level',
  'autonomy',
  'permissionMode',
  'tierCeiling',
  'allowedTools',
  'disallowedTools',
  'hooks',
  'env',
  'apiKeyHelper',
  'apiKey',
  'secrets',
  'connections',
  'grants',
  'schedules',
  'tasks',
  'namespace',
  'relaySubject',
  'capabilities',
  'readsOutsideText',
  'marks',
  'executionMode',
  'budgets',
  'limits',
  'workspace',
  'behavior',
  'isSystem',
  'home',
  'desks',
] as const;

/**
 * Who an agent is and how it shows: the only part of its manifest that
 * crosses. `id` is the minted one, the same as the put's `agentId`.
 */
export const AgentsSyncManifestSchema = z
  .strictObject({
    id: RelayAgentIdSchema,
    name: z.string().min(1).max(256),
    displayName: z.string().max(100).optional(),
    description: z.string().max(16_000).optional(),
    runtime: RuntimeTypeSchema,
    model: z.string().min(1).max(256).optional(),
    effort: z.enum(EFFORT_LEVELS).optional(),
    persona: z.string().max(4_000).optional(),
    personaEnabled: z.boolean().optional(),
  })
  .refine((manifest) => jsonByteLength(manifest) <= AGENT_COMPUTER_MAX_MANIFEST_BYTES, {
    message: 'Manifest is too large',
  });

/** See {@link AgentsSyncManifestSchema}. */
export type AgentsSyncManifest = z.infer<typeof AgentsSyncManifestSchema>;

/**
 * A package the home installed and approved: its name, pinned version, the
 * fingerprint of its files (`contentHash`, the same `sha256:<hex>` hash the
 * home's install record and approval carry), and optionally the exact commit
 * it came from. A computer never installs from this alone: it installs only a
 * package whose files match `contentHash`, fetches only the exact `commit`
 * when one is given (never the latest), and installs nothing without a hash.
 */
export const AgentsSyncPackageSchema = z.strictObject({
  name: z
    .string()
    .min(1)
    .max(214)
    .regex(/^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/),
  version: z
    .string()
    .min(1)
    .max(64)
    .regex(/^\d+\.\d+\.\d+(?:[-+][\w.+-]*)?$/),
  contentHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  commit: z
    .string()
    .regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/)
    .optional(),
});

/** See {@link AgentsSyncPackageSchema}. */
export type AgentsSyncPackage = z.infer<typeof AgentsSyncPackageSchema>;

/** Whether a body fits one frame. */
const fitsOneFrame = (body: unknown) => jsonByteLength(body) <= AGENT_COMPUTER_MAX_BODY_BYTES;

/** The put, under `agents.sync.facts`: the allow list, a version, and the author. */
export const AgentsSyncFactsPutSchema = z
  .strictObject({
    op: z.literal('agents.sync'),
    agentId: RelayAgentIdSchema,
    /** Rises with each new set of facts; a resend keeps its version. */
    factsVersion: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    /** The agent's author in rooms, or `null`. A label: never authority. */
    authorId: z.string().min(1).max(AGENTS_SYNC_MAX_AUTHOR_ID_CHARS).nullable(),
    manifest: AgentsSyncManifestSchema,
    files: z
      .array(
        z.strictObject({
          name: z.enum(AGENTS_SYNC_IDENTITY_FILES),
          text: IdentityFileTextSchema,
        })
      )
      .max(AGENT_COMPUTER_MAX_IDENTITY_FILES),
    packages: z.array(AgentsSyncPackageSchema).max(AGENT_COMPUTER_MAX_PACKAGES),
  })
  .refine((put) => put.manifest.id === put.agentId, {
    message: 'The manifest names the agent the put is for',
  })
  // Case-insensitively, so `SOUL.md` and `soul.md` cannot both land on a
  // computer whose file system folds case.
  .refine(
    (put) => new Set(put.files.map((file) => file.name.toLowerCase())).size === put.files.length,
    { message: 'Each identity file is named once' }
  )
  .refine(fitsOneFrame, { message: 'Too large to send in one frame' });

/** See {@link AgentsSyncFactsPutSchema}. */
export type AgentsSyncFactsPut = z.infer<typeof AgentsSyncFactsPutSchema>;

/** See {@link AgentsSyncRemoveSchema}. */
export type AgentsSyncRemove = z.infer<typeof AgentsSyncRemoveSchema>;

/** Either request. */
export type AgentsSyncRequest = AgentsSyncFactsPut | AgentsSyncRemove;

/** The optional feature under which a put's answer says which runtime would run the agent. */
export const AGENTS_SYNC_LAUNCH_FEATURE = 'agents.sync.launch' satisfies AgentComputerFeature;

/**
 * The runtimes a launch answer may name: each runtime DorkOS runs a turn on.
 * Any other name is refused, at both ends.
 *
 * **This list is part of the feature.** Adding a runtime means a new feature
 * name (for example `agents.sync.launch.2`), never an edit to this list,
 * because an older home in the support window refuses an unknown value: the
 * whole answer, folders and all, would be refused and the put sent again on
 * every status.
 */
export const AGENTS_SYNC_LAUNCH_RUNTIMES = ['claude-code', 'codex', 'opencode', 'doe'] as const;

/** One of {@link AGENTS_SYNC_LAUNCH_RUNTIMES}. */
export type AgentsSyncLaunchRuntime = (typeof AGENTS_SYNC_LAUNCH_RUNTIMES)[number];

/**
 * Whether a runtime type is one a launch answer may name.
 *
 * @param type - A runtime type.
 */
export function isAgentsSyncLaunchRuntime(type: string): type is AgentsSyncLaunchRuntime {
  return (AGENTS_SYNC_LAUNCH_RUNTIMES as readonly string[]).includes(type);
}

/**
 * Which runtime would run the agent on the computer, as the computer reports
 * it: the agent's own runtime when it is registered there, otherwise the
 * computer's default, otherwise `null` (no runtime there can run it). Only the
 * runtime for now; a model or effort would come as new optional fields.
 *
 * On the home it is a label only: nothing there runs, picks a runtime, grants
 * a power or chooses a path because of it.
 */
export const AgentsSyncLaunchSchema = z.strictObject({
  runtime: z.enum(AGENTS_SYNC_LAUNCH_RUNTIMES).nullable(),
});

/** See {@link AgentsSyncLaunchSchema}. */
export type AgentsSyncLaunch = z.infer<typeof AgentsSyncLaunchSchema>;

/** The answer to a put: the folders the computer chose, each under its own data folder. */
export const AgentsSyncFactsAnswerSchema = z.strictObject({
  agentId: RelayAgentIdSchema,
  homePath: ComputerPathSchema,
  deskPath: ComputerPathSchema,
});

/** The answer to a put with `agents.sync.launch` agreed: the folders, and the launch facts. */
export const AgentsSyncLaunchAnswerSchema = z.strictObject({
  ...AgentsSyncFactsAnswerSchema.shape,
  launch: AgentsSyncLaunchSchema,
});

/** The answer to a put; `launch` only with `agents.sync.launch` agreed. */
export type AgentsSyncFactsAnswer = z.infer<typeof AgentsSyncFactsAnswerSchema> & {
  launch?: AgentsSyncLaunch;
};

/** The answer to a remove. */
export const AgentsSyncRemoveAnswerSchema = z.strictObject({ agentId: RelayAgentIdSchema });

/**
 * The answer to a remove with `runner.lease` agreed (spec §9, step W18):
 * `released` is true when the computer held no run and no copy of the agent,
 * ended its runner lease for it, and has nothing left of it that could still
 * act. A remove never stops a run: with a copy held, the lease runs out on its own.
 */
export const AgentsSyncReleaseAnswerSchema = z.strictObject({
  agentId: RelayAgentIdSchema,
  released: z.boolean(),
});

/** The answer to a remove; `released` only with `runner.lease` agreed. */
export type AgentsSyncRemoveAnswer = z.infer<typeof AgentsSyncRemoveAnswerSchema> & {
  released?: boolean;
};

/** Whether a request removes. */
export function isAgentsSyncRemove(request: AgentsSyncRequest): request is AgentsSyncRemove {
  return 'remove' in request;
}

/**
 * The answer a request expects, checked, or `null` when it is not that shape.
 * A put's answer carries `launch` exactly when `agents.sync.launch` was
 * agreed, and a remove's answer `released` exactly when `runner.lease` was:
 * one without it then, or one with it otherwise, is refused.
 *
 * @param request - The request it answers.
 * @param body - The `result` frame's body.
 * @param agreed - What the two agreed on the connection it came on.
 */
export function parseAgentsSyncAnswer(
  request: AgentsSyncRequest,
  body: unknown,
  agreed: readonly string[]
): AgentsSyncFactsAnswer | AgentsSyncRemoveAnswer | null {
  const schema = isAgentsSyncRemove(request)
    ? agreed.includes(RUNNER_LEASE_FEATURE)
      ? AgentsSyncReleaseAnswerSchema
      : AgentsSyncRemoveAnswerSchema
    : agreed.includes(AGENTS_SYNC_LAUNCH_FEATURE)
      ? AgentsSyncLaunchAnswerSchema
      : AgentsSyncFactsAnswerSchema;
  const parsed = schema.safeParse(body);
  return parsed.success && parsed.data.agentId === request.agentId ? parsed.data : null;
}

/** A sync request inside a request frame, as the home sends it. */
export const AgentsSyncRequestFrameSchema = z.strictObject({
  type: z.literal('request'),
  id: RelayRequestIdSchema,
  request: z.union([AgentsSyncFactsPutSchema, AgentsSyncRemoveSchema]),
});

/** See {@link AgentsSyncRequestFrameSchema}. */
export type AgentsSyncRequestFrame = z.infer<typeof AgentsSyncRequestFrameSchema>;

/** Why the home did not send a sync. */
export const AGENTS_SYNC_SKIP_REASONS = [
  /** The computer did not agree `agents.sync` and `agents.sync.facts`. */
  'computer_not_ready',
  /** The computer has no live connection. */
  'computer_away',
  /** The agent has no minted id, so nothing names it on the wire. */
  'agent_id_not_minted',
  /** The put does not fit its caps or one frame. */
  'too_large',
  /** The put is not the schema's shape (a field of the wrong kind). */
  'malformed',
] as const;

/** One of {@link AGENTS_SYNC_SKIP_REASONS}. */
export type AgentsSyncSkipReason = (typeof AGENTS_SYNC_SKIP_REASONS)[number];

/** The computer could not keep the agent's copy. Not a protocol refusal. */
export const AGENTS_SYNC_SAVE_FAILED: RelayError = {
  status: 500,
  code: 'internal',
  message: 'This computer could not keep the agent’s copy.',
};

/** What a checked encode produced: the text to seal, or why there is none. */
export type AgentsSyncEncode =
  { ok: true; text: string } | { ok: false; reason: 'too_large' | 'malformed' };

/** Whether a schema issue is a size cap rather than a wrong shape. */
function isTooLarge(issue: z.core.$ZodIssue): boolean {
  if (issue.code === 'too_big' || /too large/i.test(issue.message)) return true;
  // A union names its branches' issues inside its own.
  return (
    issue.code === 'invalid_union' &&
    issue.errors.some((branch) => branch.some((inner) => isTooLarge(inner)))
  );
}

/**
 * Encode one sync request's frame, checked against the schema the computer
 * decodes with and the inner frame cap, or say why it cannot go out. The home
 * runs this before anything is sent, so a put the computer would refuse never
 * reaches it.
 *
 * @param id - The request id.
 * @param request - The put or the remove.
 */
export function encodeAgentsSyncFrame(id: string, request: AgentsSyncRequest): AgentsSyncEncode {
  const parsed = AgentsSyncRequestFrameSchema.safeParse({ type: 'request', id, request });
  if (!parsed.success) {
    return { ok: false, reason: parsed.error.issues.some(isTooLarge) ? 'too_large' : 'malformed' };
  }
  const text = JSON.stringify(parsed.data);
  return Buffer.byteLength(text, 'utf8') <= SESSION_RELAY_MAX_INNER_FRAME_BYTES
    ? { ok: true, text }
    : { ok: false, reason: 'too_large' };
}
