/**
 * Zod schemas for the audit log (spec `audit-trail`).
 *
 * The audit log is the one append-only, hash-chained record of every action on
 * a DorkOS server. These are its wire shapes: the event as a reader sees it, and
 * the answer to "is the chain intact?".
 *
 * @module shared/audit-schemas
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';
import { nextCursorOutput, pageCursorInput, pageLimitInput, retiredPageParam } from './paging.js';

extendZodWithOpenApiOnce();

/**
 * What kind of account acted. `program` is a per-user API key, recorded as the
 * program it is, never as the person who owns it (spec `send-to-an-agent` §8.4).
 */
export const AuditActorKindSchema = z
  .enum(['person', 'agent', 'system', 'external', 'program'])
  .openapi('AuditActorKind');

/** An audit actor's kind. */
export type AuditActorKind = z.infer<typeof AuditActorKindSchema>;

/** The broad kind of operation, borrowed from GitHub's audit log. */
export const AuditOperationSchema = z
  .enum(['create', 'modify', 'remove', 'access', 'execute', 'auth'])
  .openapi('AuditOperation');

/** An audit event's operation. */
export type AuditOperation = z.infer<typeof AuditOperationSchema>;

/** How an action came out. */
export const AuditOutcomeSchema = z.enum(['ok', 'failed', 'refused']).openapi('AuditOutcome');

/** An audit event's outcome. */
export type AuditOutcome = z.infer<typeof AuditOutcomeSchema>;

/**
 * Who may read a row: every member of the space, only the accounts named in
 * `participants`, or only admins (spec `audit-trail` §3.4).
 */
export const AuditVisibilitySchema = z
  .enum(['space', 'participants', 'admins'])
  .openapi('AuditVisibility');

/** An audit event's visibility class. */
export type AuditVisibility = z.infer<typeof AuditVisibilitySchema>;

/**
 * Where an action came in. `flow-cli` is a connector call a command in an
 * agent's own shell made through the agent-shell connector door (DOR-5645), so a
 * reader can tell it from the same agent's MCP tool call.
 */
export const AuditSurfaceSchema = z
  .enum([
    'app',
    'http',
    'mcp',
    'cli',
    'relay',
    'task',
    'bridge',
    'runtime-tool',
    'system',
    'flow-cli',
  ])
  .openapi('AuditSurface');

/** An audit event's surface. */
export type AuditSurface = z.infer<typeof AuditSurfaceSchema>;

/**
 * Who acted, by a stable account id and the name they had at the time. A
 * `program` always names its key's record id (`programId`), and nothing else
 * carries one.
 */
export const AuditActorSchema = z
  .union([
    z.object({
      accountId: z.string(),
      kind: AuditActorKindSchema.exclude(['program']),
      name: z.string(),
    }),
    z.object({
      /** The person who owns the program's key. */
      accountId: z.string(),
      kind: z.literal('program'),
      name: z.string(),
      /** The key's record id. Never the key. */
      programId: z.string(),
    }),
  ])
  .openapi('AuditActor');

/** An audit actor. */
export type AuditActor = z.infer<typeof AuditActorSchema>;

/** Where the action came from: surface, and the session or run it belongs to. */
export const AuditSourceSchema = z
  .object({
    surface: AuditSurfaceSchema,
    runtime: z.string().optional(),
    sessionId: z.string().optional(),
    turnId: z.string().optional(),
    taskRunId: z.string().optional(),
    toolCallId: z.string().optional(),
    /** The network address, on `admins` rows only (sign-ins). */
    ip: z.string().optional(),
    /** The browser or client, on `admins` rows only (sign-ins). */
    userAgent: z.string().optional(),
    /**
     * Set, with `hostId`, on a row another computer reported (spec
     * `space-computer-contract` §5.7): its report, kept apart from this home's
     * own decisions. Its name is read from the computer record when shown.
     */
    via: z.literal('computer').optional(),
    /** The computer record that reported the row (`dork:host:` and a ULID), with `via`. */
    hostId: z.string().max(64).optional(),
  })
  .openapi('AuditSource');

/** An audit event's source. */
export type AuditSource = z.infer<typeof AuditSourceSchema>;

/** What was acted on. */
export const AuditTargetSchema = z
  .object({
    type: z.string(),
    id: z.string(),
    name: z.string().optional(),
    containerId: z.string().optional(),
  })
  .openapi('AuditTarget');

/** An audit event's target. */
export type AuditTarget = z.infer<typeof AuditTargetSchema>;

/** One field that changed. A secret field carries `redacted: true` and no values. */
export const AuditChangeSchema = z
  .object({
    field: z.string(),
    before: z.unknown().optional(),
    after: z.unknown().optional(),
    redacted: z.boolean().optional(),
  })
  .openapi('AuditChange');

/** One changed field. */
export type AuditChange = z.infer<typeof AuditChangeSchema>;

/** Records elsewhere that this event points at. */
export const AuditLinksSchema = z
  .object({
    activityId: z.string().optional(),
    approvalId: z.string().optional(),
    traceId: z.string().optional(),
    causedBy: z.string().optional(),
    connectorAttemptId: z.string().optional(),
    /**
     * The `dork:` references of what the event is about and where it came from: a
     * published page's `dork:page:<id>` and the chat its turn ran in (spec
     * `publish-and-share` §8.6). Never a link, a key or a password.
     */
    refs: z.array(z.string()).optional(),
    /**
     * The ids of the `turn.marked` rows a turn had when a mark held, carded or refused
     * something (spec `fewer-asks` §5.2), so the row says which reads caused it. Empty when the
     * turn was held by something no read names.
     */
    markEvents: z.array(z.string()).optional(),
    /** The `agent.file_changed` row of the file version a beat ran from. */
    fileChange: z.string().optional(),
  })
  .openapi('AuditLinks');

/** An audit event's links. */
export type AuditLinks = z.infer<typeof AuditLinksSchema>;

/**
 * Who said yes on the card an action waited for (DOR-5626): their account,
 * their name at the time, and whether they were signed in. `signedIn` false
 * names no person: login was off, so nobody was signed in to say who answered.
 * Its `accountId` is then the unidentified id (`unidentified`), never the
 * owner's, and its name is "Local operator".
 */
export const AuditApproverSchema = z
  .object({
    accountId: z.string(),
    name: z.string(),
    signedIn: z.boolean(),
  })
  .openapi('AuditApprover');

/** An audit event's approver. */
export type AuditApprover = z.infer<typeof AuditApproverSchema>;

/** One audit event, as a reader sees it. */
export const AuditEventSchema = z
  .object({
    seq: z.number().int().positive(),
    id: z.string(),
    at: z.string(),
    spaceId: z.string().nullable(),
    actor: AuditActorSchema,
    onBehalfOf: z
      .array(
        z.object({
          accountId: z.string(),
          via: z.enum(['schedule', 'delegation', 'room-turn', 'extension', 'bridge']),
        })
      )
      .optional(),
    credential: z.object({ kind: z.string(), idHash: z.string() }).optional(),
    source: AuditSourceSchema,
    action: z.string(),
    operation: AuditOperationSchema,
    target: AuditTargetSchema.nullable(),
    outcome: AuditOutcomeSchema,
    error: z.string().optional(),
    change: z.array(AuditChangeSchema).optional(),
    reason: z.string().optional(),
    links: AuditLinksSchema.optional(),
    summary: z.string(),
    visibility: AuditVisibilitySchema,
    participants: z.array(z.string()).optional(),
    /**
     * `'outside'` on an allowed call by a caller the member directory made no member of
     * (spec `member-checks` §7.2); absent for a member and on every older row.
     */
    member: z.literal('outside').optional(),
    /** Who said yes on the card this action waited for; absent when none was answered. */
    approver: AuditApproverSchema.optional(),
    prevHash: z.string(),
    hash: z.string(),
  })
  .openapi('AuditEvent');

/** One audit event. */
export type AuditEvent = z.infer<typeof AuditEventSchema>;

/** The most rows one chain check walks; a longer log is checked in pages. */
export const AUDIT_VERIFY_MAX_ROWS = 100_000;

/**
 * Which part of the chain to check: from `fromSeq` (default the first row), at
 * most `limit` rows (default and ceiling {@link AUDIT_VERIFY_MAX_ROWS}), linking
 * the first row to `prevHash` when given.
 */
export const AuditVerifyQuerySchema = z
  .object({
    fromSeq: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(AUDIT_VERIFY_MAX_ROWS).optional(),
    /**
     * The `lastHash` the previous page answered, so the link across the page
     * boundary is checked. Optional: without it the stored row before
     * `fromSeq` is used.
     */
    prevHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  })
  .openapi('AuditVerifyQuery');

/** Input to a chain check. */
export type AuditVerifyQuery = z.infer<typeof AuditVerifyQuerySchema>;

/** Whether the chain is intact, and where it first breaks if not. */
export const AuditVerifyResultSchema = z
  .object({
    ok: z.boolean(),
    checked: z.number().int().nonnegative(),
    lastSeq: z.number().int().nonnegative(),
    lastHash: z.string(),
    firstBreak: z.object({ seq: z.number().int(), reason: z.string() }).optional(),
    /** Set when rows remain past this page: check again from here. */
    nextFromSeq: z.number().int().positive().optional(),
  })
  .openapi('AuditVerifyResult');

/** The result of a chain check. */
export type AuditVerifyResult = z.infer<typeof AuditVerifyResultSchema>;

/** The most audit events one query returns. */
export const AUDIT_QUERY_MAX_LIMIT = 200;

/**
 * Filters for reading the audit log, newest first (by `seq`, which never
 * changes), a page at a time: pass the last page's `nextCursor` as `cursor`.
 * The cursor is sealed to the reader who got it.
 */
export const AuditQuerySchema = z
  .object({
    /** Only events this account did. */
    actorId: z.string().min(1).optional(),
    /** Only events done to this thing (an agent id, a package name, …). */
    targetId: z.string().min(1).optional(),
    /** Only actions starting with this, e.g. `config.` or `runtime.tool_used`. */
    action: z.string().min(1).max(128).optional(),
    /** Only this kind of operation. */
    operation: AuditOperationSchema.optional(),
    /** Only events in this session. */
    sessionId: z.string().min(1).optional(),
    /** Only events at or after this time (ISO 8601). */
    since: z.string().datetime({ offset: true }).optional(),
    /** Only events before this time (ISO 8601). */
    until: z.string().datetime({ offset: true }).optional(),
    /** The `nextCursor` of the page before; leave it out for the first page. */
    cursor: pageCursorInput,
    /** Refused: the old page key. */
    beforeSeq: retiredPageParam('beforeSeq'),
    /** How many, newest first. */
    limit: pageLimitInput(AUDIT_QUERY_MAX_LIMIT),
  })
  .openapi('AuditQuery');

/** Filters for reading the audit log. */
export type AuditQuery = z.infer<typeof AuditQuerySchema>;

/** One page of audit events, newest first. */
export const AuditQueryResultSchema = z
  .object({
    events: z.array(AuditEventSchema),
    /** Pass as `cursor` for the next page; null on the last one. */
    nextCursor: nextCursorOutput,
  })
  .openapi('AuditQueryResult');

/** One page of audit events. */
export type AuditQueryResult = z.infer<typeof AuditQueryResultSchema>;

/**
 * One audit event, with what its links point at resolved: the Activity row it
 * was copied from, the approval a spent token came from, and the session it
 * happened in (with whether the reader may open that session's transcript).
 * The trace id stays on `event.links`.
 */
export const AuditGetResultSchema = z
  .object({
    event: AuditEventSchema,
    /** The Activity row `links.activityId` names, when it still exists. */
    activity: z
      .object({
        id: z.string(),
        eventType: z.string(),
        summary: z.string(),
        occurredAt: z.string(),
      })
      .optional(),
    /** The approval `links.approvalId` names, when it still exists. */
    approval: z
      .object({
        id: z.string(),
        capabilityTitle: z.string(),
        summary: z.string(),
        state: z.enum(['pending', 'granted', 'denied']),
        decidedAt: z.string().optional(),
      })
      .optional(),
    /** The session the event happened in, and whether the reader may read it. */
    session: z.object({ id: z.string(), readable: z.boolean() }).optional(),
  })
  .openapi('AuditGetResult');

/** One audit event with its links resolved. */
export type AuditGetResult = z.infer<typeof AuditGetResultSchema>;

/** Everything one account did or had done to it: the per-account timeline. */
export const AuditTimelineQuerySchema = AuditQuerySchema.omit({ actorId: true, targetId: true })
  .extend({
    /** The account: an agent's id, a person's account id, or `install:…`. */
    accountId: z.string().min(1),
  })
  .openapi('AuditTimelineQuery');

/** Input to a per-account timeline. */
export type AuditTimelineQuery = z.infer<typeof AuditTimelineQuerySchema>;

/** A page of one session's transcript. */
export const TranscriptReadQuerySchema = z
  .object({
    /** The session to read. */
    sessionId: z.string().min(1),
    /** Skip this many messages from the start. */
    offset: z.coerce.number().int().nonnegative().default(0),
    /** How many messages to return. */
    limit: z.coerce.number().int().positive().max(200).default(50),
  })
  .openapi('TranscriptReadQuery');

/** Input to a transcript read. */
export type TranscriptReadQuery = z.infer<typeof TranscriptReadQuerySchema>;

/** One message of a transcript, as `transcript_read` returns it. */
export const TranscriptMessageSchema = z
  .object({
    id: z.string(),
    role: z.enum(['user', 'assistant']),
    /** The text, cut at 8,000 characters. */
    content: z.string(),
    timestamp: z.string().optional(),
    /** The tools used in the message, with inputs and results cut the same way. */
    toolCalls: z
      .array(
        z.object({
          toolName: z.string(),
          status: z.string(),
          input: z.string().optional(),
          result: z.string().optional(),
        })
      )
      .optional(),
  })
  .openapi('TranscriptMessage');

/** One message of a transcript. */
export type TranscriptMessage = z.infer<typeof TranscriptMessageSchema>;

/** A page of one session's transcript. */
export const TranscriptPageSchema = z
  .object({
    messages: z.array(TranscriptMessageSchema),
    /** How many messages the transcript holds in all. */
    total: z.number().int().nonnegative(),
  })
  .openapi('TranscriptPage');

/** A page of one session's transcript. */
export type TranscriptPage = z.infer<typeof TranscriptPageSchema>;
