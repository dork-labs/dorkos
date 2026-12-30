/**
 * The computer's answers to relayed requests (spec `everything-is-a-space`
 * B2): the owner's own DorkOS on the web listing an agent's chats, holding a
 * chat's stream open, sending and stopping, all over the one connection this
 * computer dialed out to its pinned hub.
 *
 * Who is calling is decided here, not by the protocol: everything that
 * arrives over the relay is the `relayed` caller, never a person and never
 * "at this computer". So:
 *
 * - it serves only a person's own chats with a registered, non-system agent
 *   (`relay-serves.ts`), and a chat it does not serve is answered exactly as
 *   one that does not exist;
 * - a message starts its turn as `session-relay`, at the agent's own level;
 * - an approval or a denial is acted on only with a passkey proof that passes
 *   every check (`relay-approvals.ts`, spec B4b), and `interaction.approval`
 *   is advertised only while a passkey is pinned. An answer to a question is
 *   refused until it can carry a proof of its own (B4e): it puts words into a
 *   turn a person started at full power, so `interaction.question` is not
 *   advertised and nothing here answers one;
 * - nothing a request carries names a folder, a runtime, an account or a
 *   permission: a new chat's folder comes from Mesh, never from the request;
 * - every request, stream and the connection's end is written to the audit
 *   log as the owner, on the `relay` surface, naming the chat but never what
 *   was said.
 *
 * Every dependency is injected, so the rules are tested with fakes; the live
 * wiring is `index.ts`.
 *
 * @module services/core/session-relay/relay-request-server
 */
import type { InterruptReceipt, QueuedMessage, SessionStaysOn } from '@dorkos/shared/schemas';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import {
  RelayRequestSchema,
  SESSION_RELAY_MAX_INFLIGHT_REQUESTS,
  SESSION_RELAY_MAX_OPEN_STREAMS,
  type RelayComputerFrame,
  type RelayError,
  type RelayRequest,
  type RelayWebFrame,
  type SessionRelayFeature,
} from '@dorkos/shared/session-relay';
import { BoundaryError } from '../../../lib/boundary.js';
import { logger } from '../../../lib/logger.js';
import { WEB_NEW_CHATS_MAX, type HandOverNowAnswer } from '@dorkos/shared/turn-hand-over';
import type { DurableStreamSink } from '../streams/durable-stream-sink.js';
import type { SessionStreamRequest } from '../streams/session-stream-plan.js';
import type { RelayRequestServer } from './dialer/relay-dialer-types.js';
import {
  relayAgentById,
  relayAgentForSession,
  type RelayAgent,
  type RelaySessionFacts,
} from './relay-serves.js';
import { newApprovalChallengeBook, type ApprovalChallengeBook } from './approval-challenges.js';
import { challengeApproval, respondApproval, type RelayApprovalDeps } from './relay-approvals.js';
import {
  RELAY_ANSWER_REFUSED,
  RELAY_CHAT_STAYS,
  RELAY_INTERNAL,
  RELAY_INVALID,
  RELAY_NO_AGENT,
  RELAY_NOT_FOUND,
  RELAY_OUTSIDE_BOUNDARY,
  RELAY_RATE_LIMITED,
  relayLaunchRefusal,
} from './relay-errors.js';
import { recordRelayAudit, type RelayAuditEntry } from './relay-audit.js';
import { relayChatSummaries } from './relay-chat-list.js';
import { relayedMessage } from './relay-send.js';
import { RelayStreamSink } from './relay-stream-sink.js';

/**
 * What this computer always serves over the relay. `interaction.approval` is
 * added only while an approvals passkey is pinned
 * ({@link SessionRelayRequestServer.features}); `interaction.question` is left
 * out until an answer can carry a passkey proof (spec B4e). `request.device`
 * says this computer reads the browser a request names (`relay-devices.ts`).
 */
export const RELAY_SERVED_FEATURES: readonly SessionRelayFeature[] = [
  'chats.list',
  'session.stream',
  'session.send',
  'session.interrupt',
  'request.device',
];

/** The few things the relay asks of a chat's runtime. */
export interface RelayRuntime {
  /** The runtime's type, for a synthesized interrupt receipt. */
  readonly type: string;
  /** Stop the chat's running turn. */
  interruptQuery(sessionId: string): Promise<InterruptReceipt>;
}

/** Everything the request server reads and calls; the approval deps are in {@link RelayApprovalDeps}. */
export interface RelayRequestServerDeps extends RelayApprovalDeps {
  /** Every registered agent, read fresh for each request. */
  agents: () => readonly RelayAgent[];
  /**
   * The server's records for one chat, or `null` when no such chat exists. A
   * chat that exists is never `null`, even when it cannot be served, so a
   * `newChat` can never land on it.
   */
  locateSession: (sessionId: string) => Promise<RelaySessionFacts | null>;
  /** The chats listed in an agent's folder, with their records. */
  listAgentSessions: (agent: RelayAgent) => Promise<RelaySessionFacts[]>;
  /** Everything a chat's stream needs but the reader, resuming after `resume` when given. */
  resolveStreamPlan: (
    facts: RelaySessionFacts,
    resume: string | undefined
  ) => Promise<Omit<SessionStreamRequest, 'principal'>>;
  /** Deliver a chat's durable stream to a sink until either side ends it. */
  deliverSessionStream: (sink: DurableStreamSink, plan: SessionStreamRequest) => Promise<void>;
  /**
   * Start or feed a chat from one message, through the turn port (`handOverTurn`
   * in `services/runs`, handed in at startup, T6); `undefined` before startup
   * wired the run record.
   */
  handOverTurn: (input: StartTurnInput) => Promise<HandOverNowAnswer> | undefined;
  /** Where a chat stays after its agent left (W18); `undefined` when it can take a turn. */
  staysOn?: (sessionId: string) => SessionStaysOn | undefined;
  /** The runtime that owns a chat. */
  resolveRuntime: (sessionId: string) => Promise<RelayRuntime>;
  /** Empty a chat's queue, returning what was waiting. */
  clearQueuedMessages: (sessionId: string) => QueuedMessage[];
  /**
   * Stop a chat's turn as the Stop button does: through the turn port, written
   * on the run with its receipt (DOR-5015, W9); `stopChatTurn` in `services/runs`.
   */
  stopTurn(sessionId: string, runtime: RelayRuntime): Promise<InterruptReceipt>;
}

/** One stream slot: reserved when asked for, holding its sink once open. */
interface StreamSlot {
  sink: RelayStreamSink | null;
  /** The web side closed it before it opened. */
  closedEarly: boolean;
}

/** What one relay connection holds. Replaced whole when the connection ends. */
interface Connection {
  inflight: number;
  streams: Map<string, StreamSlot>;
  /** The approval challenges issued on this connection; they end with it. */
  approvals: ApprovalChallengeBook;
}

/**
 * How many chats started over the relay may be running a turn at once, across
 * every connection. The in-flight cap ends when a send is accepted, long
 * before its turn does, so without this a hub could start chats without end.
 * One past it waits for a slot (admission, `services/runs/web-chat-cap.ts`).
 */
export const RELAY_MAX_LIVE_NEW_CHATS = WEB_NEW_CHATS_MAX;

/** Why the port refused a start before saving it, or `undefined` for any other throw. */
function refusedAtStart(error: unknown): string | undefined {
  if (!(error instanceof Error) || error.name !== 'TurnStartRefusedError') return undefined;
  const { reason } = error as Error & { reason?: unknown };
  return typeof reason === 'string' ? reason : undefined;
}

/** Answers the requests one computer's relay connection carries. */
export class SessionRelayRequestServer implements RelayRequestServer {
  private conn: Connection;

  /**
   * Hold the server's dependencies.
   *
   * @param deps - See {@link RelayRequestServerDeps}.
   */
  constructor(private readonly deps: RelayRequestServerDeps) {
    this.conn = this.freshConnection();
  }

  /**
   * {@inheritDoc RelayRequestServer.features}
   *
   * `interaction.approval` joins while a passkey is pinned and readable.
   */
  features(): readonly string[] {
    return this.deps.approvalKeys()
      ? [...RELAY_SERVED_FEATURES, 'interaction.approval']
      : RELAY_SERVED_FEATURES;
  }

  /** {@inheritDoc RelayRequestServer.handle} */
  handle(frame: RelayWebFrame, emit: (frame: RelayComputerFrame) => void): void {
    try {
      if (frame.type === 'stream.close') {
        this.closeStream(frame.streamId);
        return;
      }
      if (frame.type !== 'request') return;
      this.accept(frame.id, frame.request, emit);
    } catch (error) {
      // Never out of `handle`: the dialer's listener would drop the connection.
      logger.warn('[SessionRelay] A relayed request failed', { error: (error as Error).name });
      if (frame.type === 'request')
        emit({ type: 'error', id: frame.id, ok: false, error: RELAY_INTERNAL });
    }
  }

  /** {@inheritDoc RelayRequestServer.endStream} */
  endStream(streamId: string, error: RelayError): boolean {
    const sink = this.conn.streams.get(streamId)?.sink;
    if (!sink) return false;
    sink.fail(error);
    return true;
  }

  /** {@inheritDoc RelayRequestServer.closeAll} */
  closeAll(): void {
    const ended = this.conn;
    this.conn = this.freshConnection();
    for (const slot of ended.streams.values()) {
      if (slot.sink) slot.sink.closeWithConnection();
      else slot.closedEarly = true;
    }
    ended.streams.clear();
    this.audit({
      action: 'relay.connection.closed',
      operation: 'access',
      outcome: 'ok',
      summary: 'The connection to DorkOS on the web closed',
    });
  }

  private freshConnection(): Connection {
    return {
      inflight: 0,
      streams: new Map(),
      approvals: newApprovalChallengeBook(),
    };
  }

  /** Check the limits, then run the request with exactly one answer. */
  private accept(id: string, raw: unknown, emit: (frame: RelayComputerFrame) => void): void {
    // The dialer already parsed the frame; parsed again here so this server
    // never trusts a caller it did not check itself.
    const parsed = RelayRequestSchema.safeParse(raw);
    if (!parsed.success) {
      this.audit({
        action: 'relay.request',
        operation: 'access',
        outcome: 'refused',
        summary: 'Refused a request from the web that was not valid',
      });
      emit({ type: 'error', id, ok: false, error: RELAY_INVALID });
      return;
    }
    const request = parsed.data;
    const conn = this.conn;
    const limited = (error: RelayError): void => {
      this.audit({
        action: `relay.${request.op}`,
        operation: 'access',
        outcome: 'refused',
        sessionId: 'sessionId' in request ? request.sessionId : undefined,
        summary: 'Refused a request from the web: too many at once',
      });
      refuse(error);
    };
    const refuse = (error: RelayError): void => {
      if (request.op === 'session.stream') {
        emit({ type: 'stream.end', streamId: request.streamId, error });
      } else {
        emit({ type: 'error', id, ok: false, error });
      }
    };
    if (conn.inflight >= SESSION_RELAY_MAX_INFLIGHT_REQUESTS) {
      limited(RELAY_RATE_LIMITED);
      return;
    }
    if (request.op === 'session.stream') {
      if (conn.streams.has(request.streamId)) {
        // An `error`, never a `stream.end` for that id: the open stream with
        // the same id is still live, and the hub must not think it ended.
        emit({
          type: 'error',
          id,
          ok: false,
          error: { ...RELAY_INVALID, message: 'That stream is already open.' },
        });
        return;
      }
      if (conn.streams.size >= SESSION_RELAY_MAX_OPEN_STREAMS) {
        limited(RELAY_RATE_LIMITED);
        return;
      }
      conn.streams.set(request.streamId, { sink: null, closedEarly: false });
    }
    conn.inflight += 1;
    void this.run(conn, id, request, emit, refuse).finally(() => {
      conn.inflight -= 1;
    });
  }

  private async run(
    conn: Connection,
    id: string,
    request: RelayRequest,
    emit: (frame: RelayComputerFrame) => void,
    refuse: (error: RelayError) => void
  ): Promise<void> {
    const answer = (body: unknown): void => emit({ type: 'result', id, ok: true, body });
    try {
      switch (request.op) {
        case 'chats.list':
          return await this.listChats(request.agentId, answer, refuse);
        case 'session.stream':
          return await this.openStream(conn, request, emit);
        case 'session.send':
          return await this.send(conn, request, answer, refuse);
        case 'session.interrupt':
          return await this.interrupt(request.sessionId, answer, refuse);
        case 'interaction.challenge':
        case 'interaction.respond':
          return await this.approval(conn, request, answer, refuse);
      }
    } catch (error) {
      logger.warn('[SessionRelay] A relayed request failed', {
        op: request.op,
        error: (error as Error).name,
      });
      const sessionId = 'sessionId' in request ? request.sessionId : undefined;
      this.audit({
        action: `relay.${request.op}`,
        operation: 'access',
        outcome: 'failed',
        sessionId,
        summary: 'A request from DorkOS on the web failed',
      });
      if (request.op === 'session.stream') {
        const slot = conn.streams.get(request.streamId);
        if (slot?.sink) slot.sink.fail(RELAY_INTERNAL);
        else {
          conn.streams.delete(request.streamId);
          refuse(RELAY_INTERNAL);
        }
        return;
      }
      refuse(RELAY_INTERNAL);
    }
  }

  /** Whether the relay serves this chat: the one check every chat request makes. */
  async relayServesSession(sessionId: string): Promise<RelaySessionFacts | null> {
    const facts = await this.deps.locateSession(sessionId);
    return facts && relayAgentForSession(facts, this.deps.agents()) ? facts : null;
  }

  /** Whether the relay serves this agent: registered, and not a system agent. */
  relayServesAgent(agentId: string): RelayAgent | null {
    return relayAgentById(this.deps.agents(), agentId);
  }

  private async listChats(
    agentId: string,
    answer: (body: unknown) => void,
    refuse: (error: RelayError) => void
  ): Promise<void> {
    const agent = this.relayServesAgent(agentId);
    if (!agent) {
      this.audit({
        action: 'relay.chats.list',
        operation: 'access',
        outcome: 'refused',
        summary: "Refused to list an agent's chats from the web",
      });
      refuse(RELAY_NO_AGENT);
      return;
    }
    const chats = relayChatSummaries(
      await this.deps.listAgentSessions(agent),
      agent,
      this.deps.agents()
    );
    this.audit({
      action: 'relay.chats.list',
      operation: 'access',
      outcome: 'ok',
      target: { type: 'agent', id: agent.id },
      summary: "Listed an agent's chats from the web",
    });
    answer({ chats });
  }

  private async openStream(
    conn: Connection,
    request: Extract<RelayRequest, { op: 'session.stream' }>,
    emit: (frame: RelayComputerFrame) => void
  ): Promise<void> {
    const { streamId, sessionId } = request;
    const slot = conn.streams.get(streamId);
    if (!slot) return;
    const facts = await this.relayServesSession(sessionId);
    if (!facts) {
      conn.streams.delete(streamId);
      this.audit({
        action: 'relay.session.stream',
        operation: 'access',
        outcome: 'refused',
        sessionId,
        summary: 'Refused to open a chat from the web',
      });
      emit({ type: 'stream.end', streamId, error: RELAY_NOT_FOUND });
      return;
    }
    const plan = await this.deps.resolveStreamPlan(facts, request.resume);
    // Closed by the viewer, or by the connection, while the plan resolved.
    if (slot.closedEarly || conn !== this.conn) {
      conn.streams.delete(streamId);
      if (conn === this.conn) emit({ type: 'stream.end', streamId });
      return;
    }
    const sink = new RelayStreamSink(streamId, emit, (ending) => {
      if (conn.streams.get(streamId) === slot) conn.streams.delete(streamId);
      this.audit({
        action: 'relay.session.stream.closed',
        operation: 'access',
        outcome: 'ok',
        sessionId,
        summary:
          ending === 'closed-by-viewer'
            ? 'Closed a chat on the web'
            : "A chat's stream to the web ended",
      });
    });
    slot.sink = sink;
    this.audit({
      action: 'relay.session.stream',
      operation: 'access',
      outcome: 'ok',
      sessionId,
      summary: 'Opened a chat from the web',
    });
    // The relayed caller sees pending questions and approvals, so the page can
    // draw them (`askEntitlement`); answering is decided per request above.
    void this.deps
      .deliverSessionStream(sink, { ...plan, principal: { kind: 'relayed' } })
      .catch(() => sink.fail(RELAY_INTERNAL))
      .finally(() => sink.end());
  }

  private closeStream(streamId: string): void {
    const slot = this.conn.streams.get(streamId);
    if (!slot) return;
    if (slot.sink) slot.sink.closeByViewer();
    else slot.closedEarly = true;
  }

  private async send(
    conn: Connection,
    request: Extract<RelayRequest, { op: 'session.send' }>,
    answer: (body: unknown) => void,
    refuse: (error: RelayError) => void
  ): Promise<void> {
    const { sessionId } = request;
    const refused = (error: RelayError): void => {
      this.audit({
        action: 'relay.session.send',
        operation: 'execute',
        outcome: 'refused',
        sessionId,
        summary: 'Refused a message from the web',
      });
      refuse(error);
    };
    const facts = await this.deps.locateSession(sessionId);
    const placed = relayedMessage(request, facts, this.deps.agents());
    if (!placed.ok) {
      refused(placed.error);
      return;
    }
    // Saved nothing yet: a message there would wait for an agent that has left.
    if (this.deps.staysOn?.(sessionId)) {
      refused(placed.startsChat ? RELAY_NOT_FOUND : RELAY_CHAT_STAYS);
      return;
    }
    // A new chat takes one of the web's slots until its turn is over, and
    // waits for one when they are all taken (admission, T6); a message into an
    // existing chat adds at most one turn to a chat the owner already has.
    const agentId = placed.startsChat ? request.newChat?.agentId : undefined;
    let answered: HandOverNowAnswer | undefined;
    try {
      answered = await this.deps.handOverTurn({
        sessionId,
        content: placed.message.content,
        origin: placed.startsChat
          ? { kind: 'session-relay', newChat: true }
          : { kind: 'session-relay' },
        tier: 'owner',
        ...(placed.message.cwd !== undefined ? { cwd: placed.message.cwd } : {}),
        ...(agentId !== undefined ? { agentId } : {}),
      });
    } catch (error) {
      if (error instanceof BoundaryError) {
        refused(RELAY_OUTSIDE_BOUNDARY);
        return;
      }
      // Refused before anything was saved (`TurnStartRefusedError`): no such
      // agent, or words past the cap.
      const reason = refusedAtStart(error);
      if (reason !== undefined) {
        refused(reason === 'invalid_agent_path' ? RELAY_NO_AGENT : RELAY_INVALID);
        return;
      }
      throw error;
    }
    if (!answered) {
      refused(RELAY_INTERNAL);
      return;
    }
    if (answered.kind === 'refused') {
      refused(relayLaunchRefusal(answered.reason));
      return;
    }
    this.audit({
      action: 'relay.session.send',
      operation: placed.startsChat ? 'create' : 'execute',
      outcome: 'ok',
      sessionId,
      summary: placed.startsChat ? 'Started a chat from the web' : 'Sent a message from the web',
    });
    const id = answered.kind === 'handed' ? answered.receipt?.canonicalId : undefined;
    answer({ sessionId: id && /^[0-9a-f-]{36}$/.test(id) ? id : sessionId });
  }

  private async interrupt(
    sessionId: string,
    answer: (body: unknown) => void,
    refuse: (error: RelayError) => void
  ): Promise<void> {
    if (!(await this.relayServesSession(sessionId))) {
      this.audit({
        action: 'relay.session.interrupt',
        operation: 'execute',
        outcome: 'refused',
        sessionId,
        summary: 'Refused to stop a chat from the web',
      });
      refuse(RELAY_NOT_FOUND);
      return;
    }
    const runtime = await this.deps.resolveRuntime(sessionId);
    // As the Stop button: the queue first, then the turn, and whatever was
    // waiting goes back to the web side's composer on every outcome.
    const cancelledQueued = this.deps.clearQueuedMessages(sessionId);
    let receipt: InterruptReceipt;
    try {
      receipt = await this.deps.stopTurn(sessionId, runtime);
    } catch {
      // The run already has its `failed` receipt.
      receipt = { outcome: 'failed', reason: 'delivery-failed', runtime: runtime.type };
    }
    this.audit({
      action: 'relay.session.interrupt',
      operation: 'execute',
      outcome: receipt.outcome === 'failed' ? 'failed' : 'ok',
      sessionId,
      summary: 'Stopped a chat from the web',
    });
    answer({ receipt, cancelledQueued });
  }

  /** An approval challenge or a signed answer; a question answer is refused (B4e). */
  private async approval(
    conn: Connection,
    request: Extract<RelayRequest, { op: 'interaction.challenge' | 'interaction.respond' }>,
    answer: (body: unknown) => void,
    refuse: (error: RelayError) => void
  ): Promise<void> {
    const { sessionId } = request;
    if (request.op === 'interaction.respond' && request.answer.kind === 'answer') {
      this.refuseAnswer(sessionId, refuse);
      return;
    }
    const facts = await this.relayServesSession(sessionId);
    if (!facts) {
      this.audit({
        action: `relay.${request.op}`,
        operation: 'execute',
        outcome: 'refused',
        sessionId,
        summary: 'Refused an approval from the web',
      });
      refuse(RELAY_NOT_FOUND);
      return;
    }
    if (request.op === 'interaction.challenge') {
      challengeApproval(this.deps, conn.approvals, facts.cwd, request, answer, refuse);
      return;
    }
    if (request.answer.kind === 'answer') return; // Refused above; this narrows the type.
    await respondApproval(
      this.deps,
      conn.approvals,
      facts.cwd,
      sessionId,
      request.answer,
      answer,
      refuse
    );
  }

  /** An answer to a question: refused until it can carry a passkey proof (B4e). */
  private refuseAnswer(sessionId: string, refuse: (error: RelayError) => void): void {
    this.audit({
      action: 'relay.interaction.respond',
      operation: 'execute',
      outcome: 'refused',
      sessionId,
      summary: 'Refused an answer from the web',
    });
    refuse(RELAY_ANSWER_REFUSED);
  }

  /** Record one relayed action (see `relay-audit.ts`). */
  private audit(entry: RelayAuditEntry): void {
    recordRelayAudit(this.deps, entry);
  }
}
