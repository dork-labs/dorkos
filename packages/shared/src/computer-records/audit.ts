/**
 * The audit-side record kinds (spec `computer-side-starts-alone` §5.5): a tool
 * use, an Activity line, a Full-autonomy action, a config write and sign-in
 * evidence. Each carries what today's writer takes, minus who acted: no
 * payload names an actor. The space side takes the actor from the record's
 * stamped actor and its run or chat, so a computer's record never reads as a
 * person's. On a Mac an audit row's actor still comes from the ambient
 * request scope, as today.
 *
 * @module shared/computer-records/audit
 */
import { z } from 'zod';
import { ActivityCategorySchema } from '../activity-schemas.js';
import { AuditOperationSchema, AuditOutcomeSchema } from '../audit-schemas.js';
import {
  boundedJson,
  LineSchema,
  RecordChatIdSchema,
  recordBase,
  RecordIdSchema,
  ShortTextSchema,
} from './base.js';

/** What an audit row acted on. */
const RecordAuditTargetSchema = z.strictObject({
  type: ShortTextSchema,
  id: ShortTextSchema,
  name: LineSchema.optional(),
  containerId: ShortTextSchema.optional(),
});

/** An audit row, as `recordAudit` takes it, minus who and where (the writer's scope). */
const AuditEntrySchema = z.strictObject({
  via: z.literal('audit'),
  action: ShortTextSchema,
  operation: AuditOperationSchema,
  target: RecordAuditTargetSchema.nullable().optional(),
  outcome: AuditOutcomeSchema,
  error: LineSchema.optional(),
  change: z
    .array(
      z.strictObject({
        field: ShortTextSchema,
        before: boundedJson(4_000).optional(),
        after: boundedJson(4_000).optional(),
        redacted: z.boolean().optional(),
      })
    )
    .max(50)
    .optional(),
  summary: LineSchema,
});

/**
 * Which moment of a runtime's own tool call a row records (step W14): still
 * running when the reply ended, or a helper started. Absent, the call
 * finished. The space writes every phase under one action and a summary from
 * its own table, never from this word.
 */
const ToolCallPhaseSchema = z.enum(['still_running', 'helper_started']);

/** Most characters of a tool's input another computer reports: the rest is named by its digest. */
export const REMOTE_TOOL_INPUT_MAX = 8_000;

/** A runtime's tool call, as `recordRuntimeToolCall` takes it. */
const ToolCallEntrySchema = z.strictObject({
  via: z.literal('tool_call'),
  runtime: z.string().min(1).max(64),
  toolCallId: ShortTextSchema,
  name: ShortTextSchema,
  input: z.string().max(16_000),
  outcome: AuditOutcomeSchema,
  error: LineSchema.optional(),
  helperId: ShortTextSchema.optional(),
  phase: ToolCallPhaseSchema.optional(),
  /** sha256 of the whole input as the runtime ran it, before any cut. */
  inputDigest: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .optional(),
  /** `input` is the first {@link REMOTE_TOOL_INPUT_MAX} characters of a longer one. */
  inputTruncated: z.literal(true).optional(),
  /** `error` was cut at 2,000 characters. */
  errorTruncated: z.literal(true).optional(),
});

/** One tool use: an audit row, or a runtime's tool call. */
export const ToolUseRecordSchema = z.strictObject({
  ...recordBase('tool_use'),
  entry: z.discriminatedUnion('via', [AuditEntrySchema, ToolCallEntrySchema]),
});

/** Extra facts for a row: at most 50 keys, each value bounded JSON. */
const FactsSchema = z
  .record(z.string().max(100), boundedJson(4_000))
  .refine((facts) => Object.keys(facts).length <= 50, 'at most 50 keys');

/**
 * One Activity line, as `ActivityService.emit` takes it, minus its actor. It
 * is DorkOS's or an account advisor's (`by`), as today's producers write it;
 * a person's own act is never a record.
 */
export const ActivityRecordSchema = z.strictObject({
  ...recordBase('activity'),
  by: z.enum(['dorkos', 'advisor']),
  advisorId: RecordIdSchema.optional(),
  category: ActivityCategorySchema,
  eventType: ShortTextSchema,
  resourceType: ShortTextSchema.nullable().optional(),
  resourceId: z.string().min(1).max(4_096).nullable().optional(),
  resourceLabel: LineSchema.nullable().optional(),
  summary: LineSchema,
  linkPath: z.string().min(1).max(2_000).nullable().optional(),
  metadata: FactsSchema.nullable().optional(),
});

/**
 * Something a chat at Full autonomy did, as `recordFullAction` takes it,
 * minus its agent; its chat is `chatId`.
 */
export const FullActionRecordSchema = z.strictObject({
  ...recordBase('full_action'),
  actionId: ShortTextSchema,
  did: LineSchema,
  limit: LineSchema,
  summary: LineSchema.optional(),
  facts: FactsSchema.optional(),
});

/** One config section's write, as `logConfigWrite` takes it. */
export const ConfigWriteRecordSchema = z.strictObject({
  ...recordBase('config_write'),
  subsystem: ShortTextSchema,
  section: z.string().min(1).max(100),
  before: boundedJson(64_000),
  after: boundedJson(64_000),
});

/**
 * MCP servers worth looking at after a turn saw them fail to connect
 * (`McpAuthEvidence`). The folder probed is the checked agent's home, so the
 * record names none.
 */
export const McpSignInEvidenceRecordSchema = z.strictObject({
  ...recordBase('mcp_sign_in_evidence'),
  chatId: RecordChatIdSchema,
  serverNames: z.array(ShortTextSchema).min(1).max(100),
});
