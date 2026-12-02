/**
 * An agent computer's answers to its home's reads (spec
 * `space-computer-contract` §5 and §6.2, step W8, DOR-5289): the chats of the
 * runtimes it runs, their history, snapshots and other reads, its chat list's
 * changes, and each chat's raw stream.
 *
 * Only an agent-computer pin's connection brings a read here, and only once
 * both sides named it (`wire-clients/hub-features.ts`). The home is the
 * computer's own side, so it may read any chat of any runtime this computer
 * runs, and only by these reads: nothing here opens a file a read names, and a
 * chat's folder is this computer's own record of it, never a path the home
 * sent. A folder listing reads only a folder this computer's boundary allows.
 *
 * **Answers go in parts** (`wire/reads.ts`): JSON, base64url, cut into
 * `read.part` frames with their index and `last` mark, then the stream's end.
 * An answer past the cap is refused whole. Between parts the connection is
 * given time to drain, so a large answer never overflows its send buffer.
 *
 * **The raw stream** (`session.stream`): the runtime's own events, each framed
 * with this process's epoch, the generation of the seq space that numbered it
 * and its seq. A resume point from another epoch or generation, or one the
 * runtime cannot serve gap-free, ends the stream with `stale_cursor`: the
 * home then takes a fresh snapshot. Nothing the durable stream adds for a
 * local window (the snapshot, the canvas, the runs, the ask filter) is added
 * here: the home adds its own.
 *
 * The computer sends what it has, unfiltered, to its home only; the home takes
 * from it only what its allow lists name (`wire/read-answers.ts`).
 *
 * @module services/core/session-relay/agent-computer-server
 */
import type { AgentRuntime, SessionOpts } from '@dorkos/shared/agent-runtime';
import {
  SESSION_RELAY_MAX_OPEN_STREAMS,
  type RelayComputerFrame,
  type RelayError,
} from '@dorkos/shared/session-relay';
import { StaleResumeCursorError } from '@dorkos/shared/session-stream';
import {
  READ_PART_EVENT,
  ReadRequestSchema,
  STALE_STREAM_CURSOR,
  SERVED_READ_FEATURES,
  readParts,
  readTooLarge,
  REMOTE_MAX_OPEN_READS,
  RawStreamRequestSchema,
  type AnsweredReadOp,
  type RawStreamRequest,
  type ReadRequest,
} from '@dorkos/shared/wire/reads';
import { WATCH_EVENT } from '@dorkos/shared/wire/read-answers';
import { logger } from '../../../lib/logger.js';
import { STREAM_EPOCH, parseResumeCursor, streamFrameId } from '../../../lib/stream-cursor.js';
import { RELAY_INTERNAL, RELAY_NOT_FOUND, RELAY_RATE_LIMITED } from './relay-errors.js';

/** A chat on this computer, as its own records place it. */
export interface LocatedChat {
  /** The runtime that holds it. */
  runtime: AgentRuntime;
  /** Its folder on this computer. */
  cwd: string;
  /** The runtime's own id for it. */
  internalId: string;
  /** Its context, as this computer's own stream would read it. */
  ctx: SessionOpts;
}

/** What the read server reads, all of it this computer's own. */
export interface AgentComputerReadDeps {
  /** A runtime this computer runs, by its type, or `null`. Never a forwarding one. */
  runtime(type: string): AgentRuntime | null;
  /** Where a chat is on this computer, or `null` when it has no such chat. */
  locate(sessionId: string): Promise<LocatedChat | null>;
  /** A folder a list may read, as this computer's boundary allows it, or `null`. */
  folder(cwd: string): Promise<string | null>;
}

/** One frame the read server takes from its home. */
export type AgentComputerReadFrame =
  | { type: 'request'; id: string; request: ReadRequest | RawStreamRequest }
  | { type: 'stream.close'; streamId: string };

/** Give the connection time to drain before the next part; resolves `false` when it is gone. */
export type Pace = () => Promise<boolean>;

const settled: Pace = () => Promise.resolve(true);

/** The reads and raw streams of an agent computer's connection to its home. */
export class AgentComputerReadServer {
  private readonly open = new Map<string, AbortController>();
  /** The open reads answered in parts, apart from the streams. */
  private readonly answering = new Set<string>();

  /**
   * Hold this computer's own readers.
   *
   * @param deps - See {@link AgentComputerReadDeps}.
   */
  constructor(private readonly deps: AgentComputerReadDeps) {}

  /** The features it serves: every read, and with `session.snapshot` the raw stream. */
  features(): readonly string[] {
    return SERVED_READ_FEATURES;
  }

  /**
   * Take one frame. Never throws: a failure ends that read or stream.
   *
   * @param frame - A read, a raw stream, or closing one.
   * @param emit - Send a frame back on this connection.
   * @param pace - Wait for the connection to drain; none waits by default.
   */
  handle(
    frame: AgentComputerReadFrame,
    emit: (frame: RelayComputerFrame) => void,
    pace: Pace = settled
  ): void {
    if (frame.type === 'stream.close') {
      this.close(frame.streamId);
      return;
    }
    const { request } = frame;
    const end = (error?: RelayError) =>
      emit({ type: 'stream.end', streamId: request.streamId, ...(error ? { error } : {}) });
    if (this.open.has(request.streamId)) {
      emit({ type: 'error', id: frame.id, ok: false, error: RELAY_INTERNAL });
      return;
    }
    const answered = request.op !== 'session.stream' && request.op !== 'sessions.watch';
    if (!this.roomFor(answered)) return end(RELAY_RATE_LIMITED);
    const stop = new AbortController();
    this.open.set(request.streamId, stop);
    if (answered) this.answering.add(request.streamId);
    const run =
      request.op === 'session.stream'
        ? this.stream(request, stop.signal, emit)
        : this.read(request, stop.signal, emit, pace);
    void run
      .then(
        (error) => error,
        (error: unknown) => {
          logger.warn('[SessionRelay] A read from the home failed', {
            error: (error as Error).name,
          });
          return RELAY_INTERNAL;
        }
      )
      .then((error) => {
        if (this.open.get(request.streamId) !== stop) return;
        this.open.delete(request.streamId);
        this.answering.delete(request.streamId);
        if (!stop.signal.aborted) end(error ?? undefined);
      });
  }

  /**
   * Stop one read or stream from this side without ending it on the wire:
   * whoever calls this sends the end.
   *
   * @param streamId - The stream.
   */
  stop(streamId: string): void {
    this.close(streamId);
  }

  /** The connection ended: stop every read and stream it opened. */
  closeAll(): void {
    for (const stop of this.open.values()) stop.abort();
    this.open.clear();
    this.answering.clear();
  }

  private close(streamId: string): void {
    this.open.get(streamId)?.abort();
    this.open.delete(streamId);
    this.answering.delete(streamId);
  }

  /**
   * Whether another read or stream may open: reads answered in parts have
   * {@link REMOTE_MAX_OPEN_READS} places of their own, and the raw streams and
   * list watches share the rest of {@link SESSION_RELAY_MAX_OPEN_STREAMS}.
   */
  private roomFor(answered: boolean): boolean {
    const reads = this.answering.size;
    return answered
      ? reads < REMOTE_MAX_OPEN_READS
      : this.open.size - reads < SESSION_RELAY_MAX_OPEN_STREAMS - REMOTE_MAX_OPEN_READS;
  }

  /** One read: its answer in parts, or why there is none. */
  private async read(
    raw: ReadRequest,
    signal: AbortSignal,
    emit: (frame: RelayComputerFrame) => void,
    pace: Pace
  ): Promise<RelayError | null> {
    // Parsed again here, so this server trusts no caller it did not check.
    const parsed = ReadRequestSchema.safeParse(raw);
    if (!parsed.success) return RELAY_NOT_FOUND;
    const request = parsed.data;
    if (request.op === 'sessions.watch') return this.watch(request, signal, emit);
    const answer = await this.answer(request);
    if (answer === null) return RELAY_NOT_FOUND;
    const parts = readParts(answer);
    if (!parts) return readTooLarge(request.op);
    for (const part of parts) {
      if (signal.aborted || !(await pace())) return null;
      emit({
        type: 'stream.frame',
        streamId: request.streamId,
        frame: { event: READ_PART_EVENT, data: part },
      });
    }
    return null;
  }

  /** The answer to one read, or `null` when the runtime or the chat is not here. */
  private async answer(request: Extract<ReadRequest, { op: AnsweredReadOp }>): Promise<unknown> {
    const runtime = this.deps.runtime(request.runtime);
    if (!runtime) return null;
    switch (request.op) {
      case 'session.list': {
        const cwd = await this.deps.folder(request.cwd);
        return cwd === null ? null : { sessions: await runtime.listSessions(cwd) };
      }
      case 'runtime.describe': {
        const capabilities = runtime.getCapabilities();
        return {
          supportsCostTracking: capabilities.supportsCostTracking,
          supportsResume: capabilities.supportsResume,
        };
      }
      case 'runtime.models':
        return { models: await runtime.getSupportedModels(request.sessionId) };
      case 'runtime.subagents':
        return { subagents: await runtime.getSupportedSubagents() };
      case 'runtime.commands': {
        const cwd = request.cwd === undefined ? undefined : await this.deps.folder(request.cwd);
        if (cwd === null) return null;
        return { registry: await runtime.getCommands(request.forceRefresh, cwd) };
      }
      case 'runtime.dependencies':
        return { checks: await runtime.checkDependencies() };
      default:
        return this.ofChat(runtime, request);
    }
  }

  /** A read of one chat, when the chat is this runtime's. */
  private async ofChat(
    runtime: AgentRuntime,
    request: Extract<ReadRequest, { sessionId: string; op: AnsweredReadOp }>
  ): Promise<unknown> {
    const chat = await this.deps.locate(request.sessionId);
    if (!chat || chat.runtime !== runtime) return null;
    const { cwd, internalId, ctx } = chat;
    const id = request.sessionId;
    switch (request.op) {
      case 'session.get': {
        const session = await runtime.getSession(cwd, internalId);
        return { session: session ? { ...session, id } : null };
      }
      case 'session.history':
        return { messages: await runtime.getMessageHistory(cwd, internalId) };
      case 'session.snapshot': {
        const snapshot = await runtime.getSessionSnapshot(ctx, id);
        // Read after the snapshot: the cursor it carries belongs to this space.
        const generation = runtime.streamGeneration(ctx, id);
        return { epoch: STREAM_EPOCH, generation, snapshot };
      }
      case 'session.tasks':
        return { tasks: await runtime.getSessionTasks(cwd, internalId) };
      case 'session.etag':
        return { etag: await runtime.getSessionETag(cwd, internalId) };
      case 'session.lastIds':
        return { ids: await runtime.getLastMessageIds(id) };
      case 'session.readFrom':
        return await runtime.readFromOffset(cwd, internalId, request.offset);
      default:
        return null;
    }
  }

  /** A runtime's chat list as it changes, one frame per change, until closed. */
  private async watch(
    request: Extract<ReadRequest, { op: 'sessions.watch' }>,
    signal: AbortSignal,
    emit: (frame: RelayComputerFrame) => void
  ): Promise<RelayError | null> {
    const runtime = this.deps.runtime(request.runtime);
    if (!runtime) return RELAY_NOT_FOUND;
    const events = runtime.subscribeSessionList({ permissionMode: 'default' });
    for await (const event of abortable(events, signal)) {
      if (event.type === 'session_status') continue;
      emit({
        type: 'stream.frame',
        streamId: request.streamId,
        frame: { event: WATCH_EVENT, data: event },
      });
    }
    return null;
  }

  /** One chat's raw stream, from its resume point, until closed. */
  private async stream(
    request: RawStreamRequest,
    signal: AbortSignal,
    emit: (frame: RelayComputerFrame) => void
  ): Promise<RelayError | null> {
    if (!RawStreamRequestSchema.safeParse(request).success) return RELAY_NOT_FOUND;
    const chat = await this.deps.locate(request.sessionId);
    if (!chat || chat.runtime !== this.deps.runtime(request.runtime)) return RELAY_NOT_FOUND;
    const { runtime, ctx } = chat;
    const id = request.sessionId;
    const generation = runtime.streamGeneration(ctx, id);
    let since: number | undefined;
    if (request.resume !== undefined) {
      const cursor = parseResumeCursor(request.resume, undefined, { resourceId: id });
      // Another process's epoch, or another seq space: nothing here to resume.
      if (!cursor || cursor.generation !== generation) return STALE_STREAM_CURSOR;
      since = cursor.seq;
    }
    let events: AsyncIterable<{ type: string; seq: number }>;
    try {
      events = runtime.subscribeSession(ctx, id, since, signal);
    } catch (error) {
      if (error instanceof StaleResumeCursorError) return STALE_STREAM_CURSOR;
      throw error;
    }
    for await (const event of abortable(events, signal)) {
      emit({
        type: 'stream.frame',
        streamId: request.streamId,
        frame: { event: event.type, data: event, id: streamFrameId(id, generation, event.seq) },
      });
    }
    return null;
  }
}

/**
 * Iterate until the source ends or the signal aborts. A source parked on a
 * wait is let go at the abort rather than awaited, and returned either way.
 */
async function* abortable<T>(source: AsyncIterable<T>, signal: AbortSignal): AsyncGenerator<T> {
  const iterator = source[Symbol.asyncIterator]();
  const aborted = new Promise<null>((resolve) => {
    if (signal.aborted) resolve(null);
    else signal.addEventListener('abort', () => resolve(null), { once: true });
  });
  try {
    for (;;) {
      const next = await Promise.race([iterator.next(), aborted]);
      if (next === null || next.done) return;
      yield next.value;
    }
  } finally {
    void iterator.return?.();
  }
}
