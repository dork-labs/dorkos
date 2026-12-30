/**
 * What a home takes from a computer's answer to each read (spec
 * `space-computer-contract` §6.2, step W8, DOR-5289): an allow list per read.
 *
 * A computer's answer is untrusted data. Each schema here names only the
 * fields the home takes, and parsing drops everything else. A field that could
 * drive a decision on the home is not here at all: who started a chat or
 * wrote a message (`origin*`, `chatMessages`, `roomMessage`, `promptSource`,
 * `startedBy`), its permission mode, tier or level, outsider marks, ceilings,
 * approvals and asks, its account, its canvas, runs and queue, and the times
 * that order runs. The home fills those from its own records, or leaves them
 * out. A folder (`cwd`) is kept only so the home can name it back to the same
 * computer; it is never opened on the home.
 *
 * Every nested value is taken the same way: a message part only of a listed
 * kind and only its listed fields, a tool call with no ask or approval on it,
 * and a raw stream event only of a listed type with its listed fields. Asks,
 * cards, sign-ins, elicitations, images the home would fetch, commands to the
 * home's screen or browser, run and dispatch ids, app references, and
 * everything the home's own records say (runs, the queue, the canvas,
 * activity) never come from a computer. One ask is read on its own: a
 * runtime's approval ask, by {@link remoteNativeAsk}, so the home can build
 * its own card; the event itself is never taken.
 *
 * @module shared/wire/read-answers
 */
import { z } from 'zod';
import {
  CommandRegistrySchema,
  HistoryMessageSchema,
  HistoryToolCallSchema,
  MessagePartSchema,
  ModelOptionSchema,
  SessionSchema,
  SubagentInfoSchema,
  TaskItemSchema,
} from '../schemas.js';
import {
  SessionEventSchema,
  SessionTodoCountsSchema,
  type SessionEvent,
} from '../session-stream.js';
import { RelayRequestIdSchema, RelaySessionIdSchema } from '../session-relay.js';
import { ComputerFolderSchema, type AnsweredReadOp } from './reads.js';

/** Most chats one list answer holds. */
export const REMOTE_MAX_LISTED_CHATS = 10_000;

/** Most messages one history holds. */
export const REMOTE_MAX_MESSAGES = 100_000;

const capped = (max: number) => z.string().max(max);

/** A chat as a computer lists it: what a sidebar row shows, and its folder there. */
export const RemoteSessionSchema = SessionSchema.pick({
  createdAt: true,
  updatedAt: true,
  contextTokens: true,
}).extend({
  id: RelaySessionIdSchema,
  title: capped(500),
  lastMessagePreview: capped(500).optional(),
  model: capped(128).optional(),
  cwd: ComputerFolderSchema.optional(),
});

/** See {@link RemoteSessionSchema}. */
export type RemoteSession = z.infer<typeof RemoteSessionSchema>;

/**
 * Keep only `keys` of an object, or `null` when it is not one. The one way a
 * computer's nested value is taken: every field is named, nothing else passes.
 *
 * @param raw - The value as the computer sent it.
 * @param keys - The fields taken.
 */
function only(raw: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const from = raw as Record<string, unknown>;
  const kept: Record<string, unknown> = {};
  for (const key of keys) if (from[key] !== undefined) kept[key] = from[key];
  return kept;
}

/**
 * An error from a computer is a plain one: its words and details, and the
 * plain category. A code, a reason or another category would choose which
 * action card the home shows (a credits switch, a sign-in), and those are
 * the home's own records, never a computer's.
 *
 * @param kept - What the allow list kept, or `null`.
 */
function plainError(kept: Record<string, unknown> | null): Record<string, unknown> | null {
  return kept?.type === 'error' ? { ...kept, category: 'execution_error' } : kept;
}

const TOOL_CALL_FIELDS = [
  'toolCallId',
  'toolName',
  'input',
  'result',
  'progressOutput',
  'startedAt',
  'endedAt',
  'status',
] as const;

/**
 * The message parts a home takes, by kind, and the fields of each. Every
 * other kind (an ask, an approval, a sign-in, an elicitation, an image the
 * home would fetch, a denial, work left running, project add-ons) is dropped:
 * a card on the home is the home's own record, never a computer's.
 */
const PART_FIELDS: Record<string, readonly string[]> = {
  text: ['type', 'text'],
  thinking: ['type', 'text', 'isStreaming', 'elapsedMs'],
  tool_call: ['type', ...TOOL_CALL_FIELDS, 'completedAt'],
  background_task: [
    'type',
    'taskId',
    'taskType',
    'status',
    'startedAt',
    'description',
    'toolUses',
    'lastToolName',
    'summary',
    'toolUseId',
    'subagentText',
    'command',
    'durationMs',
    'ambient',
  ],
  error: ['type', 'message', 'details'],
  compact_boundary: ['type', 'trigger', 'preTokens', 'postTokens', 'durationMs', 'failed', 'error'],
};

/** Each taken kind of a message part, by the allow list, in order; the rest are dropped. */
const RemotePartsSchema = z.array(z.unknown()).transform((parts) =>
  parts.flatMap((raw) => {
    const type = (raw as { type?: unknown } | null)?.type;
    // Own keys only: a kind named after a prototype key is dropped like any other.
    const fields =
      typeof type === 'string' && Object.hasOwn(PART_FIELDS, type) ? PART_FIELDS[type] : undefined;
    const parsed = fields ? MessagePartSchema.safeParse(plainError(only(raw, fields))) : null;
    return parsed?.success ? [parsed.data] : [];
  })
);

/** Each tool call of a message, with no ask, answer or approval on it. */
const RemoteToolCallsSchema = z.array(z.unknown()).transform((calls) =>
  calls.flatMap((raw) => {
    const parsed = HistoryToolCallSchema.safeParse(only(raw, TOOL_CALL_FIELDS));
    return parsed.success ? [parsed.data] : [];
  })
);

/**
 * A message of a chat's history, as the home takes it: its words and the
 * runtime's own parts, with no claim about who sent it.
 */
export const RemoteHistoryMessageSchema = HistoryMessageSchema.pick({
  id: true,
  role: true,
  content: true,
  timestamp: true,
  messageType: true,
  commandName: true,
  commandArgs: true,
})
  .extend({
    toolCalls: RemoteToolCallsSchema.optional(),
    parts: RemotePartsSchema.optional(),
  })
  // A user message from a computer never carries a local-only type. Set to
  // `undefined` rather than deleted so the output type keeps `messageType`.
  .transform((message) =>
    message.role === 'user' &&
    (message.messageType === 'local_command_output' || message.messageType === 'compaction')
      ? { ...message, messageType: undefined }
      : message
  );

/** See {@link RemoteHistoryMessageSchema}. */
export type RemoteHistoryMessage = z.infer<typeof RemoteHistoryMessageSchema>;

/**
 * The event types a home takes from a computer's raw stream, and the fields
 * of each: the runtime's own output. A turn's start carries no words and no
 * claim about who started it (the transcript carries the words, labelled as
 * the computer's), and nothing names a run, a dispatch, an app or a URL the
 * home would open. A person's input into a turn (`turn_input`) is the home's
 * own record and never comes from a computer.
 */
const EVENT_FIELDS = {
  text_delta: ['text'],
  thinking_delta: ['text'],
  tool_call: TOOL_CALL_FIELDS,
  tool_result: TOOL_CALL_FIELDS,
  tool_progress: ['toolCallId', 'content'],
  model_request: [
    'requestId',
    'phase',
    'startedAt',
    'endedAt',
    'firstTokenAt',
    'inputTokens',
    'outputTokens',
    'model',
  ],
  todo_update: ['action', 'task', 'tasks', 'previousId'],
  subagent_update: [
    'taskId',
    'status',
    'description',
    'toolUses',
    'lastToolName',
    'summary',
    'ambient',
    'taskType',
    'command',
    'startedAt',
  ],
  hook_update: [
    'hookId',
    'status',
    'hookName',
    'hookEvent',
    'toolCallId',
    'stdout',
    'stderr',
    'exitCode',
  ],
  compact_boundary: ['startedAt', 'endedAt', 'trigger', 'preTokens', 'postTokens', 'durationMs'],
  model_substituted: ['from', 'fromName', 'to', 'toName', 'reason'],
  error: ['message', 'details'],
  turn_start: [],
  turn_end: ['terminalReason', 'stopWasRequested'],
  system_status: ['message', 'status'],
  operation_progress: ['operation', 'state', 'determinate', 'percent', 'message', 'error'],
} as const satisfies Partial<Record<SessionEvent['type'], readonly string[]>>;

/** The event types a home takes from a computer. See {@link EVENT_FIELDS}. */
export const REMOTE_EVENT_TYPES = Object.keys(EVENT_FIELDS) as (keyof typeof EVENT_FIELDS)[];

/**
 * A computer's event as the home takes it, by the allow list, or `null` when
 * its type is not taken or what is left does not parse.
 *
 * @param raw - The event as the computer sent it.
 */
export function remoteEvent(raw: unknown): SessionEvent | null {
  const type = (raw as { type?: unknown } | null)?.type;
  if (typeof type !== 'string' || !Object.hasOwn(EVENT_FIELDS, type)) return null;
  const fields = EVENT_FIELDS[type as keyof typeof EVENT_FIELDS];
  const parsed = SessionEventSchema.safeParse(plainError(only(raw, ['seq', 'type', ...fields])));
  return parsed.success ? parsed.data : null;
}

/** Most characters of a native ask's tool input the home reads. */
const NATIVE_ASK_INPUT_MAX = 256 * 1024;

/** A runtime's own approval ask, as the home reads it to build its own card. */
const RemoteNativeAskSchema = z.object({
  type: z.literal('approval_required'),
  id: RelayRequestIdSchema,
  toolName: z.string().max(256),
  input: z.string().max(NATIVE_ASK_INPUT_MAX),
  inputComplete: z.boolean().optional(),
});

/**
 * A runtime's own approval ask on a computer, or `null`: only its id, tool
 * name and input, and whether the runtime received the call's arguments. The event
 * itself is never forwarded (it is not on
 * {@link EVENT_FIELDS}); the home builds its own card from these, keyed
 * by the run its computer's status lists the ask under (step W14).
 *
 * @param raw - The event as the computer sent it.
 */
export function remoteNativeAsk(
  raw: unknown
): { askId: string; toolName: string; input: string; inputComplete?: true } | null {
  const parsed = RemoteNativeAskSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { id, toolName, input, inputComplete } = parsed.data;
  return { askId: id, toolName, input, ...(inputComplete === true ? { inputComplete } : {}) };
}

/** A snapshot as the home takes it: the transcript and the turn in progress. */
const RemoteSnapshotSchema = z.object({
  messages: z.array(RemoteHistoryMessageSchema).max(REMOTE_MAX_MESSAGES),
  earlierMessages: z.number().int().min(0).optional(),
  inProgressTurn: z.array(z.unknown()).max(REMOTE_MAX_MESSAGES).nullable(),
  cursor: z.number().int().min(0),
  status: z
    .object({
      model: capped(128).nullable().optional(),
      todoCounts: SessionTodoCountsSchema.nullable().optional(),
    })
    .optional(),
});

/** A dependency check, as a computer reports it. */
const RemoteDependencySchema = z.object({
  name: capped(200),
  description: capped(1_000),
  status: z.enum(['satisfied', 'missing', 'outdated', 'unknown']),
  version: capped(100).optional(),
  requiredVersion: capped(100).optional(),
  installHint: capped(1_000).optional(),
  infoUrl: capped(1_000).optional(),
});

/** Each read's answer, as the home takes it. */
export const READ_ANSWERS = {
  'session.list': z.object({
    sessions: z.array(RemoteSessionSchema).max(REMOTE_MAX_LISTED_CHATS),
  }),
  'session.get': z.object({ session: RemoteSessionSchema.nullable() }),
  'session.history': z.object({
    messages: z.array(RemoteHistoryMessageSchema).max(REMOTE_MAX_MESSAGES),
  }),
  'session.snapshot': z.object({
    /** The computer process's stream epoch, as its frame ids carry it. */
    epoch: z.number().int().min(0),
    /** The generation of the seq space the snapshot's cursor belongs to. */
    generation: z.string().regex(/^g\d{1,15}$/),
    snapshot: RemoteSnapshotSchema,
  }),
  'session.tasks': z.object({ tasks: z.array(TaskItemSchema).max(10_000) }),
  'session.etag': z.object({ etag: capped(256).nullable() }),
  'session.lastIds': z.object({
    ids: z.object({ user: capped(256), assistant: capped(256) }).nullable(),
  }),
  'session.readFrom': z.object({ content: z.string(), newOffset: z.number().int().min(0) }),
  'runtime.describe': z.object({
    supportsCostTracking: z.boolean(),
    supportsResume: z.boolean(),
  }),
  'runtime.models': z.object({ models: z.array(ModelOptionSchema).max(500) }),
  'runtime.subagents': z.object({ subagents: z.array(SubagentInfoSchema).max(500) }),
  'runtime.commands': z.object({ registry: CommandRegistrySchema }),
  'runtime.dependencies': z.object({ checks: z.array(RemoteDependencySchema).max(100) }),
} as const satisfies Record<AnsweredReadOp, z.ZodType>;

/** The answer to `op`, as the home takes it. */
export type ReadAnswer<Op extends AnsweredReadOp> = z.infer<(typeof READ_ANSWERS)[Op]>;

/** The stream frame event one `sessions.watch` event travels as. */
export const WATCH_EVENT = 'list';

/**
 * One event of `sessions.watch`, as the home takes it: a chat listed or
 * changed, or gone. The computer's view of a chat's status is not taken.
 */
export const RemoteListEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('session_upserted'), session: RemoteSessionSchema }),
  z.object({ type: z.literal('session_removed'), sessionId: RelaySessionIdSchema }),
]);

/** See {@link RemoteListEventSchema}. */
export type RemoteListEvent = z.infer<typeof RemoteListEventSchema>;
