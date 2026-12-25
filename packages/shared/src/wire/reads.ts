/**
 * The reads: how a home reads a chat on one of its agent computers (spec
 * `space-computer-contract` §5 and §6.2, step W8, DOR-5289).
 *
 * Each read is a request from the home, under the feature named for it in
 * {@link READ_FEATURES}, carrying the runtime type it is for and its arguments
 * as plain data. Nothing a read carries names a folder on the home's disk: a
 * chat is named by its id and the computer finds its own folder, and a folder
 * listing names only a folder the computer itself reported.
 *
 * **Every answer travels in parts.** A read opens a stream by its `streamId`;
 * the computer encodes the answer as JSON, then base64url, and sends it as
 * ordered `read.part` stream frames of at most {@link READ_PART_MAX_CHARS}
 * characters, each with its `index` (from 0) and a `last` mark, then ends the
 * stream. The home joins them only in order: a gap, a repeat, a part out of
 * order, a part after `last` or a part over the cap ends the read with
 * {@link readBroken}. A joined answer over {@link READ_ANSWER_MAX_BYTES} ends it
 * with {@link readTooLarge}. Nothing is parsed before `last`, and then only by
 * the read's own allow list (`read-answers.ts`), so the home never acts on
 * half an answer.
 *
 * **The raw stream.** On an agent-computer pin, `session.stream` carries the
 * runtime's own events, framed with the computer's own epoch, generation and
 * seq, with no snapshot and nothing the computer's durable stream adds. The
 * home sends it only with `session.snapshot` agreed, and a computer names
 * `session.snapshot` only while it serves the raw stream: the two come
 * together.
 *
 * `session.fork` keeps its feature id and is not served yet: a forked chat is
 * bound to its computer, and chats are bound from step W15.
 *
 * @module shared/wire/reads
 */
import { z } from 'zod';
import {
  RelayRequestIdSchema,
  RelaySessionIdSchema,
  ResumeCursorSchema,
  SESSION_RELAY_MAX_INNER_FRAME_BYTES,
  type RelayError,
} from '../session-relay.js';
import { AgentComputerWebFrameSchema } from '../session-relay-agent-computer.js';
import { RuntimeTypeSchema } from './status.js';
import { AgentsSyncRequestFrameSchema } from './agents.js';
import { RulesRequestFrameSchema } from './rules-signed.js';
import { TurnControlFrameSchema, TurnStartFrameSchema } from './turns.js';
import { PauseConfigFrameSchema } from './pause-config.js';
import { KitCallRequestFrameSchema } from './kit.js';
import type { AgentComputerFeature } from './features.js';

/** Every read the home sends, by op, and the feature each is agreed under. */
export const READ_FEATURES = {
  'session.list': 'session.list',
  'session.get': 'session.get',
  'session.history': 'session.history',
  'session.snapshot': 'session.snapshot',
  'session.tasks': 'session.tasks',
  'session.etag': 'session.etag',
  'session.lastIds': 'session.last-ids',
  'session.readFrom': 'session.read-from',
  'sessions.watch': 'sessions.watch',
  'runtime.describe': 'runtime.describe',
  'runtime.models': 'runtime.models',
  'runtime.subagents': 'runtime.subagents',
  'runtime.commands': 'runtime.commands',
  'runtime.dependencies': 'runtime.dependencies',
} as const satisfies Record<string, AgentComputerFeature>;

/** One read's op. See {@link READ_FEATURES}. */
export type ReadOp = keyof typeof READ_FEATURES;

/**
 * A read answered once, in parts. `sessions.watch` is the one read that is
 * not: it stays open and carries each change as its own frame.
 */
export type AnsweredReadOp = Exclude<ReadOp, 'sessions.watch'>;

/** The features a computer names when it serves the reads and the raw stream. */
export const SERVED_READ_FEATURES: readonly AgentComputerFeature[] = Object.values(READ_FEATURES);

/** The stream frame event a part of a read's answer travels as. */
export const READ_PART_EVENT = 'read.part';

/** Most base64url characters one part carries (512 KB). */
export const READ_PART_MAX_CHARS = 512 * 1024;

/** Most bytes one read's joined answer may hold (16 MB). */
export const READ_ANSWER_MAX_BYTES = 16 * 1024 * 1024;

/** Most parts one answer can take: the cap's bytes, base64url, cut into parts. */
export const READ_MAX_PARTS = Math.ceil(
  Math.ceil((READ_ANSWER_MAX_BYTES * 4) / 3) / READ_PART_MAX_CHARS
);

/** Most reads open at once against one computer; more wait. */
export const REMOTE_MAX_OPEN_READS = 8;

/** Most reads waiting for a place against one computer; past it a read is refused. */
export const REMOTE_MAX_WAITING_READS = 32;

/**
 * The prefix of every forwarding runtime's type on a home,
 * `remote:<hostId>:<runtimeType>`: declared once, read by the home's runtime
 * registry, its forwarding runtimes, and a computer refusing to read one.
 */
export const FORWARDING_RUNTIME_PREFIX = 'remote:';

/**
 * The runtime type a forwarding runtime's type names on its computer, or
 * `null` when the type is not a forwarding runtime's.
 *
 * @param type - A runtime type on the home.
 */
export function forwardedRuntimeOf(type: string): { hostId: string; runtimeType: string } | null {
  if (!type.startsWith(FORWARDING_RUNTIME_PREFIX)) return null;
  const [hostId, runtimeType, ...rest] = type.slice(FORWARDING_RUNTIME_PREFIX.length).split(':');
  if (!hostId || !runtimeType || rest.length > 0) return null;
  return ComputerRuntimeTypeSchema.safeParse(runtimeType).success ? { hostId, runtimeType } : null;
}

/** A runtime's type on the computer, as `computer.status` names it. */
export const ComputerRuntimeTypeSchema = RuntimeTypeSchema;

/** A folder on the computer, as the computer named it: a label on the home, never opened there. */
export const ComputerFolderSchema = z.string().min(1).max(1_024);

const opened = { streamId: RelayRequestIdSchema, runtime: ComputerRuntimeTypeSchema };
const ofChat = { ...opened, sessionId: RelaySessionIdSchema };

/** Every read, discriminated on `op`. */
export const ReadRequestSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('session.list'), ...opened, cwd: ComputerFolderSchema }),
  z.strictObject({ op: z.literal('session.get'), ...ofChat }),
  z.strictObject({ op: z.literal('session.history'), ...ofChat }),
  z.strictObject({ op: z.literal('session.snapshot'), ...ofChat }),
  z.strictObject({ op: z.literal('session.tasks'), ...ofChat }),
  z.strictObject({ op: z.literal('session.etag'), ...ofChat }),
  z.strictObject({ op: z.literal('session.lastIds'), ...ofChat }),
  z.strictObject({
    op: z.literal('session.readFrom'),
    ...ofChat,
    offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  }),
  z.strictObject({ op: z.literal('sessions.watch'), ...opened }),
  z.strictObject({ op: z.literal('runtime.describe'), ...opened }),
  z.strictObject({
    op: z.literal('runtime.models'),
    ...opened,
    sessionId: RelaySessionIdSchema.optional(),
  }),
  z.strictObject({ op: z.literal('runtime.subagents'), ...opened }),
  z.strictObject({
    op: z.literal('runtime.commands'),
    ...opened,
    forceRefresh: z.boolean().optional(),
    cwd: ComputerFolderSchema.optional(),
  }),
  z.strictObject({ op: z.literal('runtime.dependencies'), ...opened }),
]);

/** One read. See {@link ReadRequestSchema}. */
export type ReadRequest = z.infer<typeof ReadRequestSchema>;

/** One read as its caller builds it: everything but the stream it opens. */
export type ReadAskOf<Op extends ReadOp> = Omit<Extract<ReadRequest, { op: Op }>, 'streamId'>;

/** Any read as its caller builds it. See {@link ReadAskOf}. */
export type ReadAsk = { [Op in ReadOp]: ReadAskOf<Op> }[ReadOp];

/**
 * A chat's raw stream, as only a forwarding runtime opens it: the chat
 * operation `session.stream` with the runtime type the chat is on. The
 * runtime type is what tells it apart: a `session.stream` without one (the
 * hub's chat view) keeps the computer's own durable stream, snapshot first.
 * Sent only with `session.snapshot` agreed.
 */
export const RawStreamRequestSchema = z.strictObject({
  op: z.literal('session.stream'),
  streamId: RelayRequestIdSchema,
  runtime: ComputerRuntimeTypeSchema,
  sessionId: RelaySessionIdSchema,
  resume: ResumeCursorSchema.optional(),
});

/** See {@link RawStreamRequestSchema}. */
export type RawStreamRequest = z.infer<typeof RawStreamRequestSchema>;

/** A raw stream as its caller builds it: everything but the stream it opens. */
export type RawStreamAsk = Omit<RawStreamRequest, 'streamId'>;

/** A read, or a raw stream, inside a request frame, as the home sends it. */
export const ReadRequestFrameSchema = z.strictObject({
  type: z.literal('request'),
  id: RelayRequestIdSchema,
  request: z.union([ReadRequestSchema, RawStreamRequestSchema]),
});

/** See {@link ReadRequestFrameSchema}. */
export type ReadRequestFrame = z.infer<typeof ReadRequestFrameSchema>;

/**
 * What a home sends an agent computer: every frame of
 * `AgentComputerWebFrameSchema`, plus the reads, the agents' facts
 * (`wire/agents.ts`, W11), the rules copy (`wire/rules.ts`, W10), the kit
 * calls (`wire/kit.ts`, W13), the whole `turn.start` (`wire/turns.ts`,
 * W15), the turn's stop, answer and chats' end (W16), and pause, resume and the
 * config notice (`wire/pause-config.ts`, W19). An agent computer that names one decodes with this; the home sends
 * each only once both named it.
 */
export const HomeToAgentComputerFrameSchema = z.union([
  AgentComputerWebFrameSchema,
  ReadRequestFrameSchema,
  AgentsSyncRequestFrameSchema,
  RulesRequestFrameSchema,
  KitCallRequestFrameSchema,
  TurnStartFrameSchema,
  TurnControlFrameSchema,
  PauseConfigFrameSchema,
]);

/**
 * Encode one read's request frame, checked against its schema and the inner
 * frame cap, or `null` when it cannot go out.
 *
 * @param id - The request id.
 * @param request - The read or raw stream, with its stream id.
 */
export function encodeReadRequestFrame(
  id: string,
  request: ReadRequest | RawStreamRequest
): string | null {
  const parsed = ReadRequestFrameSchema.safeParse({ type: 'request', id, request });
  if (!parsed.success) return null;
  const text = JSON.stringify(parsed.data);
  return Buffer.byteLength(text, 'utf8') <= SESSION_RELAY_MAX_INNER_FRAME_BYTES ? text : null;
}

/** One part of a read's answer, as a `read.part` stream frame's data. */
export const ReadPartSchema = z.strictObject({
  index: z.number().int().min(0).max(READ_MAX_PARTS),
  last: z.boolean(),
  data: z
    .string()
    .max(READ_PART_MAX_CHARS)
    .regex(/^[A-Za-z0-9_-]*$/),
});

/** See {@link ReadPartSchema}. */
export type ReadPart = z.infer<typeof ReadPartSchema>;

/** Whether an op names a read. */
export function isReadOp(op: string): op is ReadOp {
  return Object.hasOwn(READ_FEATURES, op);
}

/**
 * Cut an answer into parts: its JSON, base64url, in pieces of at most
 * {@link READ_PART_MAX_CHARS}. An empty answer is one empty part.
 *
 * @param answer - The read's answer.
 * @returns The parts, or `null` when the answer passes {@link READ_ANSWER_MAX_BYTES}.
 */
export function readParts(answer: unknown): ReadPart[] | null {
  const bytes = Buffer.from(JSON.stringify(answer) ?? 'null', 'utf8');
  if (bytes.length > READ_ANSWER_MAX_BYTES) return null;
  const text = bytes.toString('base64url');
  const parts: ReadPart[] = [];
  for (let at = 0; at === 0 || at < text.length; at += READ_PART_MAX_CHARS) {
    parts.push({
      index: parts.length,
      last: false,
      data: text.slice(at, at + READ_PART_MAX_CHARS),
    });
  }
  parts[parts.length - 1]!.last = true;
  return parts;
}

/** A read ended because its answer passed {@link READ_ANSWER_MAX_BYTES}; it names the read. */
export function readTooLarge(op: ReadOp): RelayError {
  return {
    status: 413,
    code: 'read_too_large',
    message: 'That is too large to read from the other computer.',
    feature: READ_FEATURES[op],
  };
}

/** A read whose parts came with a gap, a repeat, out of order, after the last or over the cap. */
export function readBroken(op: ReadOp): RelayError {
  return {
    status: 502,
    code: 'read_broken',
    message: 'The other computer’s answer arrived broken.',
    feature: READ_FEATURES[op],
  };
}

/** A read whose joined answer was not the read's shape. */
export function readBadAnswer(op: ReadOp): RelayError {
  return {
    status: 502,
    code: 'read_bad_answer',
    message: 'The other computer’s answer could not be read.',
    feature: READ_FEATURES[op],
  };
}

/** Too many reads already waiting for this computer. */
export const READS_BUSY: RelayError = {
  status: 429,
  code: 'reads_busy',
  message: 'Too many reads are waiting for that computer. Try again shortly.',
};

/** The raw stream's resume point is from a seq space the computer no longer serves. */
export const STALE_STREAM_CURSOR: RelayError = {
  status: 409,
  code: 'stale_cursor',
  message: 'That stream position is no longer served.',
};
