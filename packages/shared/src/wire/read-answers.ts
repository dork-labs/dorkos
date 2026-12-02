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
 * A raw stream event is taken only when its type is in
 * {@link REMOTE_EVENT_TYPES}: the runtime's own output. Asks, cards, commands to
 * the home's screen or browser, and everything the home's own records say
 * (runs, the queue, the canvas, activity) never come from a computer.
 *
 * @module shared/wire/read-answers
 */
import { z } from 'zod';
import {
  CommandRegistrySchema,
  HistoryMessageSchema,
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
import { RelaySessionIdSchema } from '../session-relay.js';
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

/** A message of a chat's history, with no claim about who sent it. */
export const RemoteHistoryMessageSchema = HistoryMessageSchema.pick({
  id: true,
  role: true,
  content: true,
  toolCalls: true,
  parts: true,
  timestamp: true,
  messageType: true,
  compactMetadata: true,
  commandName: true,
  commandArgs: true,
});

/** See {@link RemoteHistoryMessageSchema}. */
export type RemoteHistoryMessage = z.infer<typeof RemoteHistoryMessageSchema>;

/** The event types a home takes from a computer's raw stream: the runtime's own output. */
export const REMOTE_EVENT_TYPES = [
  'text_delta',
  'thinking_delta',
  'tool_call',
  'tool_result',
  'tool_progress',
  'model_request',
  'todo_update',
  'subagent_update',
  'hook_update',
  'memory_recall',
  'image_attachment',
  'compact_boundary',
  'model_substituted',
  'error',
  'turn_start',
  'turn_end',
  'turn_input',
  'system_status',
  'operation_progress',
] as const satisfies readonly SessionEvent['type'][];

const REMOTE_EVENT_SET: ReadonlySet<string> = new Set(REMOTE_EVENT_TYPES);

/** What an event may say about who started or wrote it; dropped from a computer's. */
const CLAIMS = ['origin', 'chatMessages', 'roomMessage'] as const;

/**
 * A computer's event as the home takes it, or `null` when its type is not
 * taken or it does not parse. Claims about who started or wrote it are dropped.
 *
 * @param raw - The event as the computer sent it.
 */
export function remoteEvent(raw: unknown): SessionEvent | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const event = { ...(raw as Record<string, unknown>) };
  if (typeof event.type !== 'string' || !REMOTE_EVENT_SET.has(event.type)) return null;
  // Dropped before parsing, so a claim never decides whether the event is taken.
  for (const claim of CLAIMS) delete event[claim];
  const parsed = SessionEventSchema.safeParse(event);
  return parsed.success ? parsed.data : null;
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
