/**
 * A forwarding runtime: how the home reads a chat that lives on one of its
 * agent computers (spec `space-computer-contract` §6.2, step W8, DOR-5289).
 *
 * There is one for each computer and runtime type, typed
 * `remote:<hostId>:<runtimeType>`. It reads only:
 *
 * - **It never starts, steers or stops a turn.** Every member that would
 *   throws `REMOTE_TURNS_USE_TURN_PORT` before any frame is sent: a remote turn
 *   starts, stops and is answered only through the turn port.
 * - **The reads go over the wire** (`wire/reads.ts`), each only once both sides
 *   agreed it; one the computer did not agree is refused here, naming it. While
 *   the computer is away a read throws `REMOTE_COMPUTER_AWAY`.
 * - **No home path crosses.** A chat is read by its id and the computer finds
 *   its own folder; a folder listing sends only a folder the computer itself
 *   reported, and refuses any other before a frame is sent.
 * - **What comes back is the computer's claim** and passes an allow list, then
 *   gets the home's own facts (`remote-answers.ts`). A runtime's own ask is
 *   never forwarded: it goes to the home's native cards (W14).
 * - **Synchronous members answer on the home**, never waiting on the wire.
 * - **Locks are the home's** (DOR-2346), never the wire's: a lock goes when its holder
 *   closes, and all go once the computer has been away past its presence lease.
 * - **Writes that need the chat's binding** (fork, update, rename) are refused
 *   until step W15 binds chats to computers.
 *
 * @module services/core/hub-relay/forwarding-runtime/forwarding-runtime
 */
import type {
  AgentRuntime,
  DependencyCheck,
  LiveSessionRef,
  LockHolder,
  RuntimeCapabilities,
  SessionOpts,
  SessionUpdateResult,
} from '@dorkos/shared/agent-runtime';
import { RelaySessionIdSchema, type RelayError } from '@dorkos/shared/session-relay';
import type { AgentComputerFeature } from '@dorkos/shared/wire/features';
import {
  StaleResumeCursorError,
  type SessionEvent,
  type SessionListEvent,
  type SessionSnapshot,
} from '@dorkos/shared/session-stream';
import type {
  CommandRegistry,
  HistoryMessage,
  InterruptReceipt,
  ModelOption,
  Session,
  StreamEvent,
  SubagentInfo,
  TaskItem,
} from '@dorkos/shared/types';
import {
  FORWARDING_RUNTIME_PREFIX,
  READ_FEATURES,
  STALE_STREAM_CURSOR,
  type AnsweredReadOp,
  type ReadAsk,
  type ReadAskOf,
} from '@dorkos/shared/wire/reads';
import {
  RemoteListEventSchema,
  WATCH_EVENT,
  remoteEvent,
  type ReadAnswer,
} from '@dorkos/shared/wire/read-answers';
import { wireFeatureRefusal } from '@dorkos/shared/wire/features';
import { readAnswer, type ReadChannel } from './read-channel.js';
import type { ReadSlots } from './read-slots.js';
import {
  chatNotBound,
  computerAway,
  pathUnknown,
  readFailed,
  turnsUseTurnPort,
} from './remote-errors.js';
import {
  homeMessage,
  homeSession,
  homeSnapshot,
  remoteCapabilities,
  type RemoteSource,
} from './remote-answers.js';
import {
  StreamGenerations,
  readFrameId,
  wireCursor,
  type ComputerSpace,
} from './stream-generations.js';
import { FrameQueue } from './frame-queue.js';
import { endRemoteSessions, type RemoteSessionEnds } from './end-sessions.js';

/**
 * A forwarding runtime's type.
 *
 * @param hostId - The computer record's id (the ULID of its `dork:host:` reference).
 * @param runtimeType - The runtime's type on the computer.
 */
export function forwardingType(hostId: string, runtimeType: string): string {
  return `${FORWARDING_RUNTIME_PREFIX}${hostId}:${runtimeType}`;
}

/** The home's lock book: `SessionLockManager`'s members a forwarding runtime uses. */
export interface LockBook {
  acquireLock(sessionId: string, clientId: string, holder: LockHolder, token?: symbol): boolean;
  releaseLock(sessionId: string, clientId: string, token?: symbol): void;
  isLocked(sessionId: string, clientId?: string): boolean;
  getLockInfo(sessionId: string): { clientId: string; acquiredAt: number } | null;
  cleanup(sessionIds?: string[]): void;
}

/** What a forwarding runtime reads, all of it the home's own view of one computer. */
export interface ForwardingRuntimeDeps {
  /** The computer record's id: the ULID of its `dork:host:` reference. */
  hostId: string;
  /** The runtime's type on the computer. */
  runtimeType: string;
  /** What a person calls the computer. */
  computerName: () => string;
  /** The live connection, or `null` while the computer is away. */
  channel: () => ReadChannel | null;
  /** Whether the computer is present (its presence lease holds). */
  present: () => boolean;
  /** The boot its latest report named, or `null` before one. */
  bootId: () => string | null;
  /** The folders its latest report named for this runtime's live chats. */
  reportedFolders: () => readonly string[];
  /** That computer's read places, shared by its forwarding runtimes. */
  slots: ReadSlots;
  /** The home's lock book for these chats. */
  locks: LockBook;
  /** The runtime type a chat is bound to on the home, or `null`. */
  boundTo: (sessionId: string) => string | null;
  /** Hand an event the allow list did not take to the native cards: only a runtime's own ask is kept. */
  offerAsk: (raw: unknown) => void;
  /** Ends this runtime's chats on the computer (`sessions.end`, W16); none, nothing is ended. */
  ends?: RemoteSessionEnds;
}

/** A forwarding runtime: the reads of one runtime on one computer. */
export class ForwardingRuntime implements AgentRuntime {
  readonly type: string;
  private readonly source: RemoteSource;
  private readonly generations = new StreamGenerations();
  /** Folders the computer reported in an answer: the only ones a list may name. */
  private readonly folders = new Set<string>();
  /** Chats this runtime holds a lock on, released when the computer is gone. */
  private readonly locked = new Map<string, LockHolder>();
  private described: ReadAnswer<'runtime.describe'> | null = null;

  /**
   * Read one runtime on one computer.
   *
   * @param deps - See {@link ForwardingRuntimeDeps}.
   */
  constructor(private readonly deps: ForwardingRuntimeDeps) {
    this.type = forwardingType(deps.hostId, deps.runtimeType);
    const type = this.type;
    this.source = {
      type,
      get label() {
        return `${deps.computerName()} · ${deps.runtimeType}`;
      },
    };
  }

  // --- Answered on the home ---

  ensureSession(): void {
    // Nothing to write: a chat is bound to its computer at its first start (W15).
  }

  hasSession(sessionId: string): boolean {
    return this.deps.boundTo(sessionId) === this.type;
  }

  getCapabilities(): RuntimeCapabilities {
    return remoteCapabilities(this.type, this.described);
  }

  checkSessionHealth(): void {
    // The computer runs its own health tick.
  }

  getInternalSessionId(): string | undefined {
    // The computer answers every read under the home's chat id.
    return undefined;
  }

  streamGeneration(_ctx: SessionOpts, sessionId: string): string {
    return this.generations.generation(sessionId, this.deps.bootId());
  }

  /** Whether the computer has said what this runtime can read. */
  get isDescribed(): boolean {
    return this.described !== null;
  }

  /** Read what the computer says about this runtime, once, so it answers while away. */
  async describe(): Promise<void> {
    this.described = await this.read({ op: 'runtime.describe', runtime: this.deps.runtimeType });
  }

  // --- Refused: the turn port is the door ---

  sendMessage(): AsyncGenerator<StreamEvent> {
    throw turnsUseTurnPort('sendMessage');
  }

  executeCommandIntent(): AsyncGenerator<StreamEvent> {
    throw turnsUseTurnPort('executeCommandIntent');
  }

  approveTool(): boolean {
    throw turnsUseTurnPort('approveTool');
  }

  submitAnswers(): boolean {
    throw turnsUseTurnPort('submitAnswers');
  }

  submitElicitation(): boolean {
    throw turnsUseTurnPort('submitElicitation');
  }

  stopTask(): Promise<InterruptReceipt> {
    throw turnsUseTurnPort('stopTask');
  }

  interruptQuery(): Promise<InterruptReceipt> {
    throw turnsUseTurnPort('interruptQuery');
  }

  // --- Refused until chats are bound (W15) ---

  forkSession(): Promise<Session | null> {
    throw chatNotBound('Forking a chat');
  }

  updateSession(): SessionUpdateResult {
    throw chatNotBound('Changing a chat’s settings');
  }

  renameSession(): Promise<void> {
    throw chatNotBound('Renaming a chat');
  }

  endSessionsWhere(belongs: (session: LiveSessionRef) => boolean): Promise<string[]> {
    // The chats the computer named live, picked by the home's own record; `sessions.end` (W16).
    return endRemoteSessions(this.deps.ends, this.deps.runtimeType, belongs);
  }

  // --- The reads ---

  async listSessions(projectDir: string): Promise<Session[]> {
    if (!this.knownFolder(projectDir)) throw pathUnknown();
    const { sessions } = await this.read({
      op: 'session.list',
      runtime: this.deps.runtimeType,
      cwd: projectDir,
    });
    return sessions
      .filter((session) => this.mayList(session.id))
      .map((session) => {
        this.noteFolder(session.cwd);
        return homeSession(session, this.source);
      });
  }

  async getSession(_projectDir: string, sessionId: string): Promise<Session | null> {
    if (!isChatId(sessionId)) return null;
    const { session } = await this.read({ ...this.ofChat(sessionId), op: 'session.get' });
    if (!session || !this.mayList(session.id)) return null;
    this.noteFolder(session.cwd);
    return homeSession(session, this.source);
  }

  async getMessageHistory(_projectDir: string, sessionId: string): Promise<HistoryMessage[]> {
    if (!isChatId(sessionId)) return [];
    const { messages } = await this.read({ ...this.ofChat(sessionId), op: 'session.history' });
    return messages.map((message) => homeMessage(message, this.source));
  }

  async getSessionSnapshot(_ctx: SessionOpts, sessionId: string): Promise<SessionSnapshot> {
    if (!isChatId(sessionId)) throw readFailed(NO_SUCH_CHAT);
    const bootId = this.deps.bootId();
    const answer = await this.read({ ...this.ofChat(sessionId), op: 'session.snapshot' });
    if (bootId !== null) {
      this.generations.learn(sessionId, {
        bootId,
        epoch: answer.epoch,
        generation: answer.generation,
      });
    }
    return homeSnapshot(answer, this.source);
  }

  async getSessionTasks(_projectDir: string, sessionId: string): Promise<TaskItem[]> {
    if (!isChatId(sessionId)) return [];
    return (await this.read({ ...this.ofChat(sessionId), op: 'session.tasks' })).tasks;
  }

  async getSessionETag(_projectDir: string, sessionId: string): Promise<string | null> {
    if (!isChatId(sessionId)) return null;
    return (await this.read({ ...this.ofChat(sessionId), op: 'session.etag' })).etag;
  }

  async getLastMessageIds(sessionId: string): Promise<{ user: string; assistant: string } | null> {
    if (!isChatId(sessionId)) return null;
    return (await this.read({ ...this.ofChat(sessionId), op: 'session.lastIds' })).ids;
  }

  async readFromOffset(
    _projectDir: string,
    sessionId: string,
    offset: number
  ): Promise<{ content: string; newOffset: number }> {
    if (!isChatId(sessionId)) return { content: '', newOffset: offset };
    return this.read({ ...this.ofChat(sessionId), op: 'session.readFrom', offset });
  }

  async getSupportedModels(sessionId?: string): Promise<ModelOption[]> {
    const chat = sessionId !== undefined && isChatId(sessionId) ? { sessionId } : {};
    return (await this.read({ op: 'runtime.models', runtime: this.deps.runtimeType, ...chat }))
      .models;
  }

  async getSupportedSubagents(): Promise<SubagentInfo[]> {
    return (await this.read({ op: 'runtime.subagents', runtime: this.deps.runtimeType })).subagents;
  }

  async checkDependencies(): Promise<DependencyCheck[]> {
    return (await this.read({ op: 'runtime.dependencies', runtime: this.deps.runtimeType })).checks;
  }

  async getCommands(
    forceRefresh?: boolean,
    cwd?: string,
    _agentPath?: string
  ): Promise<CommandRegistry> {
    // The agent's folder on the home is never sent; a folder only when the computer reported it.
    if (cwd !== undefined && !this.knownFolder(cwd)) throw pathUnknown();
    const ask: ReadAsk = {
      op: 'runtime.commands',
      runtime: this.deps.runtimeType,
      ...(forceRefresh !== undefined ? { forceRefresh } : {}),
      ...(cwd !== undefined ? { cwd } : {}),
    };
    return (await this.read(ask as ReadAskOf<'runtime.commands'>)).registry;
  }

  subscribeSession(
    _ctx: SessionOpts,
    sessionId: string,
    sinceCursor?: number,
    signal?: AbortSignal
  ): AsyncIterable<SessionEvent> {
    const channel = this.channelFor('session.snapshot');
    let space: ComputerSpace | null = null;
    if (sinceCursor !== undefined) {
      space = this.generations.current(sessionId, this.deps.bootId());
      // A cursor from another boot, or before the home saw this chat: never resumed.
      if (space === null) throw new StaleResumeCursorError(sessionId, sinceCursor);
    }
    const resume =
      space && sinceCursor !== undefined ? wireCursor(sessionId, space, sinceCursor) : undefined;
    return this.rawEvents(channel, sessionId, resume, space, sinceCursor ?? -1, signal);
  }

  subscribeSessionList(): AsyncIterable<SessionListEvent> {
    const channel = this.channelFor(READ_FEATURES['sessions.watch']);
    return this.listEvents(channel);
  }

  // --- Locks: the home's, never the wire's ---

  acquireLock(sessionId: string, clientId: string, holder: LockHolder, token?: symbol): boolean {
    this.releaseIfGone();
    const taken = this.deps.locks.acquireLock(sessionId, clientId, holder, token);
    if (taken) {
      this.locked.set(sessionId, holder);
      // Only this holder's own end lets go of it: a later holder of the chat keeps its place.
      holder.on('close', () => {
        if (this.locked.get(sessionId) === holder) this.locked.delete(sessionId);
      });
    }
    return taken;
  }

  releaseLock(sessionId: string, clientId: string, token?: symbol): void {
    this.deps.locks.releaseLock(sessionId, clientId, token);
    if (!this.deps.locks.isLocked(sessionId)) this.locked.delete(sessionId);
  }

  isLocked(sessionId: string, clientId?: string): boolean {
    this.releaseIfGone();
    return this.deps.locks.isLocked(sessionId, clientId);
  }

  getLockInfo(sessionId: string): { clientId: string; acquiredAt: number } | null {
    this.releaseIfGone();
    return this.deps.locks.getLockInfo(sessionId);
  }

  // --- Inside ---

  /** Once the computer has been away past its lease, it holds no chat. */
  private releaseIfGone(): void {
    if (this.locked.size === 0 || this.deps.present()) return;
    this.deps.locks.cleanup([...this.locked.keys()]);
    this.locked.clear();
  }

  /**
   * Whether a chat the computer lists may reach a caller: never one whose id
   * the home has bound to another runtime, so a computer can never stand a
   * row in for a chat of this home (§6.2). Who may see what is each list
   * route's own filter, as for any chat.
   */
  private mayList(sessionId: string): boolean {
    const bound = this.deps.boundTo(sessionId);
    return bound === null || bound === this.type;
  }

  /** Remember a folder the computer reported, so a list may name it; at most {@link MAX_FOLDERS}. */
  private noteFolder(cwd: string | undefined): void {
    if (cwd === undefined || this.folders.has(cwd)) return;
    if (this.folders.size >= MAX_FOLDERS) {
      this.folders.delete(this.folders.values().next().value!);
    }
    this.folders.add(cwd);
  }

  private knownFolder(cwd: string): boolean {
    return this.folders.has(cwd) || this.deps.reportedFolders().includes(cwd);
  }

  private ofChat(sessionId: string): { runtime: string; sessionId: string } {
    return { runtime: this.deps.runtimeType, sessionId };
  }

  /** The live channel with `feature` agreed, or the refusal before anything is sent. */
  private channelFor(feature: AgentComputerFeature): ReadChannel {
    // A computer that has not reported its boot yet has no seq space to read in.
    const channel = this.deps.present() && this.deps.bootId() !== null ? this.deps.channel() : null;
    if (!channel) throw computerAway();
    if (!channel.agreed().includes(feature)) {
      throw readFailed(wireFeatureRefusal(feature));
    }
    return channel;
  }

  private read<Op extends AnsweredReadOp>(
    ask: ReadAskOf<Op> & { op: Op }
  ): Promise<ReadAnswer<Op>> {
    let channel: ReadChannel;
    try {
      channel = this.channelFor(READ_FEATURES[ask.op]);
    } catch (error) {
      return Promise.reject(error);
    }
    return readAnswer(channel, this.deps.slots, ask);
  }

  /** A chat's raw stream: each event once, in order, until it ends. */
  private async *rawEvents(
    channel: ReadChannel,
    sessionId: string,
    resume: string | undefined,
    space: ComputerSpace | null,
    after: number,
    signal: AbortSignal | undefined
  ): AsyncGenerator<SessionEvent> {
    const frames = new FrameQueue();
    const close = channel.open(
      {
        op: 'session.stream',
        runtime: this.deps.runtimeType,
        sessionId,
        ...(resume !== undefined ? { resume } : {}),
      },
      (frame) => frames.push(frame),
      (error) => frames.end(error)
    );
    const stop = () => frames.end();
    signal?.addEventListener('abort', stop, { once: true });
    let last = after;
    try {
      for (;;) {
        const next = await frames.next();
        if (next.kind === 'end') {
          // A seq space the computer no longer serves (it restarted before its
          // report reached the home): let it go and end cleanly, so the
          // window's reconnect meets `g0` and gets one fresh snapshot.
          if (next.error?.code === STALE_STREAM_CURSOR.code) this.generations.forget(sessionId);
          return;
        }
        const id = readFrameId(sessionId, next.frame.id);
        // A frame from another seq space is never relabelled: the stream ends.
        if (!id || (space && (id.epoch !== space.epoch || id.generation !== space.generation))) {
          return;
        }
        if (id.seq <= last) continue;
        last = id.seq;
        const event = remoteEvent(next.frame.data);
        if (event && event.seq === id.seq) yield event;
        else if (!event) this.deps.offerAsk(next.frame.data);
      }
    } finally {
      signal?.removeEventListener('abort', stop);
      close();
    }
  }

  /** The runtime's chat list as it changes, as the allow list takes it. */
  private async *listEvents(channel: ReadChannel): AsyncGenerator<SessionListEvent> {
    const frames = new FrameQueue();
    const close = channel.open(
      { op: 'sessions.watch', runtime: this.deps.runtimeType },
      (frame) => frames.push(frame),
      (error) => frames.end(error)
    );
    try {
      for (;;) {
        const next = await frames.next();
        if (next.kind === 'end') return;
        if (next.frame.event !== WATCH_EVENT) continue;
        const parsed = RemoteListEventSchema.safeParse(next.frame.data);
        if (!parsed.success) continue;
        const event = parsed.data;
        const id = event.type === 'session_removed' ? event.sessionId : event.session.id;
        if (!this.mayList(id)) continue;
        yield event.type === 'session_removed'
          ? event
          : { type: 'session_upserted', session: homeSession(event.session, this.source) };
      }
    } finally {
      close();
    }
  }
}

/** Most folders a forwarding runtime remembers from the computer's answers. */
const MAX_FOLDERS = 4_096;

/** A chat id the wire cannot carry names no chat there. */
const NO_SUCH_CHAT: RelayError = { status: 404, code: 'not_found', message: 'No such chat.' };

/** Whether an id can name a chat on the wire: a lowercase UUID. */
function isChatId(sessionId: string): boolean {
  return RelaySessionIdSchema.safeParse(sessionId).success;
}
