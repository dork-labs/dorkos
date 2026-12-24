/**
 * The hub's end of one computer's session relay connection (B1, DOR-2944): the
 * mirror of the computer's `relay-dialer.ts`.
 *
 * 1. The computer opens with `hello`. The hub answers with a signed `welcome`
 *    ({@link answerHello}), or a signed `refuse` and a hang-up when the two
 *    share no protocol version.
 * 2. The computer's first sealed frame must be a `finish` signed by the key
 *    this hub pinned for it ({@link PendingHubChannel.acceptFinish}). Nothing
 *    is sent or served before it verifies.
 * 3. From then on every frame is sealed. The hub sends a heartbeat every
 *    {@link HUB_RELAY_HEARTBEAT_MS} (the computer hangs up after 90 seconds of
 *    silence) and the number of web viewers, and closes on 90 seconds of the
 *    computer's own silence, on any frame that does not open or parse, and on
 *    a binary frame.
 *
 * What part 2b (the relayed chat view) uses: {@link HubComputerConnection.request},
 * {@link HubComputerConnection.openStream}, {@link HubComputerConnection.setViewers}
 * and `connected`. The reads (W8) use {@link HubComputerConnection.openRead}, and
 * an agent's facts (W11) {@link HubComputerConnection.syncAgent}. Every pending
 * request and open stream ends cleanly, with a {@link RelayError}, when the
 * connection does.
 *
 * An agent computer's connection also carries the `features` frame and calls
 * (`agent-computer-hello.ts`), only when the home's own record says it is one
 * and the `remoteComputers.enabled` experiment is on. Otherwise a `call`
 * closes the connection, as it always has.
 *
 * Nothing here makes anyone a person or a signed-in user: the connection grants
 * no session, cookie or principal.
 *
 * @module services/core/hub-relay/computer-connection
 */
import {
  RelayComputerFrameSchema,
  RelayHelloFrameSchema,
  RelaySealedFrameSchema,
  SESSION_RELAY_DEVICE_FEATURE,
  SESSION_RELAY_VERSIONS,
  decodeRelayFrame,
  encodeRelayFrame,
  parseRelayResult,
  type RelayDevice,
  type RelayError,
  type RelayRequest,
  type RelayWebFrame,
} from '@dorkos/shared/session-relay';
import { logger } from '../../../lib/logger.js';
import {
  answerHello,
  type PendingHubChannel,
  type RelayChannel,
} from '../session-relay/channel.js';
import { AgentComputerLink } from './agent-computer-hello.js';
import type {
  HubComputerConnectionOptions,
  OpenStream,
  PendingRequest,
  RelayCallRequest,
  RelayCallResult,
  RelayStreamFrame,
} from './connection-types.js';
import type { ComputerHello } from './computer-status/home-computers.js';
import {
  CONTROL_ID_PREFIX,
  homeRequestsFull,
  requestRefusal,
  roomForStream,
} from './connection-lanes.js';
import type { RequestLane } from './connection-lanes.js';
import {
  RELAY_BAD_ANSWER,
  RELAY_COMPUTER_OFFLINE,
  RELAY_HUB_BUSY,
  RELAY_REQUEST_TOO_LARGE,
  RELAY_TIMED_OUT,
} from './relay-call-errors.js';
import type { RelayFeaturesFrame } from '@dorkos/shared/session-relay-agent-computer';
import { wireFeatureRefusal, type AgentComputerFeature } from '@dorkos/shared/wire/features';
import type { AgentsSyncRequest } from '@dorkos/shared/wire/agents';
import type { KitCallRequest } from '@dorkos/shared/wire/kit';
import { kitCallOver, syncAgentOver, type WireRequestPort } from './wire-requests.js';
import {
  READ_FEATURES,
  encodeReadRequestFrame,
  isReadOp,
  type RawStreamAsk,
  type ReadAsk,
  type ReadRequest,
} from '@dorkos/shared/wire/reads';

/** How long a computer has to send `hello`, then `finish`, before the dial is dropped. */
export const HUB_RELAY_HANDSHAKE_TIMEOUT_MS = 15_000;

/** How often the hub sends a heartbeat; the computer hangs up after three missed. */
export const HUB_RELAY_HEARTBEAT_MS = 30_000;

/** How long the hub waits for any frame from the computer before hanging up. */
export const HUB_RELAY_SILENCE_TIMEOUT_MS = 90_000;

/** How long one request waits for its answer. */
export const HUB_RELAY_REQUEST_TIMEOUT_MS = 30_000;

export type {
  HubComputerConnectionOptions,
  HubRelaySigner,
  HubRelaySocket,
  RelayCallRequest,
  RelayCallResult,
  RelayStreamFrame,
} from './connection-types.js';

type State =
  | { state: 'hello' }
  | { state: 'finishing'; pending: PendingHubChannel }
  | { state: 'open'; channel: RelayChannel }
  | { state: 'closed' };

/** One computer's relay connection, as the hub holds it. */
export class HubComputerConnection {
  /** The computer this connection is for. */
  readonly computerId: string;
  private current: State = { state: 'hello' };
  private hello: ComputerHello = { features: [], appVersion: '' };
  /** The agent-computer path, or `null` on today's path. */
  private agent: AgentComputerLink | null = null;
  private viewers = 0;
  private nextId = 0;
  private readonly requests = new Map<string, PendingRequest>();
  private readonly streams = new Map<string, OpenStream>();
  /** Each open stream's opening request id, so a refusal by `error` can end it. */
  private readonly streamByRequest = new Map<string, string>();
  private handshakeTimer: ReturnType<typeof setTimeout> | null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private silenceTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Take over an upgraded socket and wait for the computer's `hello`.
   *
   * @param options - See {@link HubComputerConnectionOptions}.
   */
  constructor(private readonly options: HubComputerConnectionOptions) {
    this.computerId = options.computer.computerId;
    const { socket } = options;
    socket.on(
      'message',
      this.guarded((data: unknown, isBinary?: boolean) => this.receive(data, isBinary === true))
    );
    socket.on(
      'close',
      this.guarded(() => this.ended())
    );
    socket.on(
      'error',
      this.guarded((error: Error) => {
        logger.warn('[HubRelay] A computer connection failed', { error: error.name });
        this.close(1011);
      })
    );
    this.handshakeTimer = unref(
      setTimeout(() => {
        if (this.current.state === 'hello' || this.current.state === 'finishing') {
          logger.warn('[HubRelay] A computer did not finish the handshake in time');
          this.close(1008);
        }
      }, HUB_RELAY_HANDSHAKE_TIMEOUT_MS)
    );
  }

  /** Whether the computer has proved itself and the connection is open. */
  get connected(): boolean {
    return this.current.state === 'open';
  }

  /** The features the computer advertised in `hello`. A hint, never a permission. */
  get features(): readonly string[] {
    return this.hello.features;
  }

  /** The agent-computer features both sides named; empty on today's path. */
  get agreedFeatures(): readonly AgentComputerFeature[] {
    return this.agent?.agreed ?? [];
  }

  /**
   * Send one request answered by one `result`, and wait for its checked
   * answer. Never rejects: every failure is a `{ ok: false, error }`.
   *
   * @param request - The request; opening a stream goes through {@link openStream}.
   * @param device - The browser that asked; sent only to a computer that reads it.
   */
  request<R extends RelayCallRequest>(
    request: R,
    device?: RelayDevice
  ): Promise<RelayCallResult<R['op']>> {
    const refused = this.refusal(request, homeRequestsFull(this.requests.keys()));
    if (refused) return Promise.resolve({ ok: false, error: refused });
    const id = this.mintId('r');
    if (!this.sendInner(this.requestFrame(id, request, device))) {
      return Promise.resolve({ ok: false, error: RELAY_REQUEST_TOO_LARGE });
    }
    return this.answerTo(id, (body) => parseRelayResult(request.op, body)) as Promise<
      RelayCallResult<R['op']>
    >;
  }

  /**
   * Send one request frame the caller encoded and wait for its checked answer.
   * Refused before anything is sent unless both sides agreed `features`, and
   * when it cannot be carried whole. The `control` lane (§4.8) is outside the
   * 16-request cap. Never rejects.
   *
   * @param features - The features both sides must have agreed.
   * @param encode - The frame's text for a request id, or `null` when it cannot go out.
   * @param parse - Check the answer's body: the body, or `null`.
   * @param lane - Which lane it goes on; `control` by default.
   */
  sendControl(
    features: readonly AgentComputerFeature[],
    encode: (id: string) => string | null,
    parse: (body: unknown) => unknown,
    lane: RequestLane = 'control'
  ): Promise<{ ok: true; body: unknown } | { ok: false; error: RelayError }> {
    const missing = features.find((one) => !this.agreedFeatures.includes(one));
    const id = this.mintId(lane === 'control' ? CONTROL_ID_PREFIX : 'r');
    const text = encode(id);
    const refused =
      this.current.state !== 'open'
        ? RELAY_COMPUTER_OFFLINE
        : missing
          ? wireFeatureRefusal(missing)
          : lane === 'request' && homeRequestsFull(this.requests.keys())
            ? RELAY_HUB_BUSY
            : text !== null && this.sendText(text)
              ? null
              : RELAY_REQUEST_TOO_LARGE;
    if (refused) return Promise.resolve({ ok: false, error: refused });
    return this.answerTo(id, parse);
  }

  /** The narrow port `wire-requests.ts` sends `agents.sync` (W11) and `kit.call` (W13) through. */
  private readonly wire: WireRequestPort = {
    open: () => this.current.state === 'open',
    agreed: () => this.agreedFeatures,
    // Control-lane requests are outside the 16-request cap.
    waiting: () =>
      [...this.requests.keys()].filter((id) => !id.startsWith(CONTROL_ID_PREFIX)).length,
    mintId: () => this.mintId('r'),
    sendText: (text) => this.sendText(text),
    answerTo: (id, parse, timed) => this.answerTo(id, parse, timed),
  };

  /** The boot this connection's first status named; `null` before one, or on today's path. */
  get bootId(): string | null {
    return this.agent?.bootId ?? null;
  }

  /** See {@link syncAgentOver}. @param request - The put, or the remove. */
  syncAgent(request: AgentsSyncRequest): ReturnType<typeof syncAgentOver> {
    return syncAgentOver(this.wire, request);
  }

  /** See {@link kitCallOver}. @param request - The call. @param signal - Give it up. */
  kitCall(request: KitCallRequest, signal?: AbortSignal): ReturnType<typeof kitCallOver> {
    return kitCallOver(this.wire, request, signal);
  }

  /** Wait for the answer to request `id`, checked by `parse`, or its timeout when `timed`. */
  private answerTo(
    id: string,
    parse: (body: unknown) => unknown,
    timed = true
  ): Promise<{ ok: true; body: unknown } | { ok: false; error: RelayError }> {
    return new Promise((resolve) => {
      const timeoutMs = this.options.requestTimeoutMs ?? HUB_RELAY_REQUEST_TIMEOUT_MS;
      const timer = timed
        ? unref(
            setTimeout(() => {
              if (this.requests.delete(id)) resolve({ ok: false, error: RELAY_TIMED_OUT });
            }, timeoutMs)
          )
        : undefined;
      this.requests.set(id, { parse, resolve, timer });
    });
  }

  /**
   * Open a chat's durable stream. `onFrame` gets each frame; `onEnd` is called
   * exactly once when the computer ends the stream or the connection ends,
   * with the reason when it is a refusal. Not called after the returned close.
   *
   * @param sessionId - The chat to stream.
   * @param resume - The whole id of the last frame the viewer saw, if any.
   * @param onFrame - Each frame, in order.
   * @param onEnd - The stream ended; `error` says why when it was refused.
   * @param device - The browser that asked; sent only to a computer that reads it.
   * @returns Close the stream from this side.
   */
  openStream(
    sessionId: string,
    resume: string | undefined,
    onFrame: (frame: RelayStreamFrame) => void,
    onEnd: (error?: RelayError) => void,
    device?: RelayDevice
  ): () => void {
    const streamId = this.mintId('s');
    const request: RelayRequest = {
      op: 'session.stream',
      streamId,
      sessionId,
      ...(resume !== undefined ? { resume } : {}),
    };
    const requestId = this.mintId('r');
    const refused =
      this.refusal(request, !roomForStream(this.streams.values(), false)) ??
      (this.sendInner(this.requestFrame(requestId, request, device))
        ? null
        : RELAY_REQUEST_TOO_LARGE);
    if (refused) {
      queueMicrotask(() => onEnd(refused));
      return () => undefined;
    }
    this.streams.set(streamId, { requestId, onFrame, onEnd });
    this.streamByRequest.set(requestId, streamId);
    return () => {
      if (this.forgetStream(streamId)) this.sendInner({ type: 'stream.close', streamId });
    };
  }

  /**
   * Open one read on an agent computer (step W8): its answer, or its changes,
   * come as stream frames, and `onEnd` is called exactly once. Refused before
   * anything is sent when the read was not agreed on this connection.
   *
   * @param ask - The read, or a chat's raw stream, without the stream it opens.
   * @param onFrame - Each frame, in order.
   * @param onEnd - The read ended; `error` says why when it failed.
   * @returns Close the read from this side.
   */
  openRead(
    ask: ReadAsk | RawStreamAsk,
    onFrame: (frame: RelayStreamFrame) => void,
    onEnd: (error?: RelayError) => void
  ): () => void {
    const streamId = this.mintId('s');
    const requestId = this.mintId('r');
    const answered = isReadOp(ask.op) && ask.op !== 'sessions.watch';
    const feature = isReadOp(ask.op) ? READ_FEATURES[ask.op] : 'session.snapshot';
    const encoded = encodeReadRequestFrame(requestId, { ...ask, streamId } as ReadRequest);
    const refused =
      this.current.state !== 'open'
        ? RELAY_COMPUTER_OFFLINE
        : !this.agreedFeatures.includes(feature)
          ? wireFeatureRefusal(feature)
          : !roomForStream(this.streams.values(), answered)
            ? RELAY_HUB_BUSY
            : encoded !== null && this.sendText(encoded)
              ? null
              : RELAY_REQUEST_TOO_LARGE;
    if (refused) {
      queueMicrotask(() => onEnd(refused));
      return () => undefined;
    }
    this.streams.set(streamId, { requestId, onFrame, onEnd, answered });
    this.streamByRequest.set(requestId, streamId);
    return () => {
      if (this.forgetStream(streamId)) this.sendInner({ type: 'stream.close', streamId });
    };
  }

  /**
   * Tell the computer how many web viewers it has. At 0 it closes the relay a
   * few minutes later, so the hub can sleep.
   *
   * @param count - Viewers with one of this computer's chats open.
   */
  setViewers(count: number): void {
    this.viewers = Math.max(0, Math.min(10_000, Math.floor(count) || 0));
    if (this.heartbeatTimer) this.sendInner({ type: 'viewers', count: this.viewers });
  }

  /**
   * The connection is its computer's live one: start the heartbeat and send
   * the viewer count. Before that a dial hears only its features and answers.
   */
  live(): void {
    if (this.heartbeatTimer || this.current.state !== 'open') return;
    this.heartbeatTimer = unref(
      setInterval(() => this.sendInner({ type: 'heartbeat' }), HUB_RELAY_HEARTBEAT_MS)
    );
    this.sendInner({ type: 'viewers', count: this.viewers });
  }

  /**
   * End the connection. Every pending request and open stream ends with
   * {@link RELAY_COMPUTER_OFFLINE}.
   *
   * @param code - The WebSocket close code.
   */
  close(code = 1000): void {
    if (this.current.state === 'closed') return;
    try {
      this.options.socket.close(code, 'relay closed');
    } catch {
      // The socket is gone either way; what matters is the cleanup below.
    }
    this.ended();
  }

  /** Why a request cannot go out now, or `null` when it can. */
  private refusal(request: RelayRequest, atCap: boolean): RelayError | null {
    return requestRefusal(this.current.state === 'open', this.hello.features, request, atCap);
  }

  /**
   * A request frame, naming the browser only to a computer that advertised
   * `request.device`: every frame is strict, so an older computer would refuse
   * the field rather than ignore it.
   */
  private requestFrame(id: string, request: RelayRequest, device?: RelayDevice): RelayWebFrame {
    return device && this.hello.features.includes(SESSION_RELAY_DEVICE_FEATURE)
      ? { type: 'request', id, request, device }
      : { type: 'request', id, request };
  }

  private mintId(prefix: string): string {
    this.nextId += 1;
    return `${prefix}${this.nextId}`;
  }

  /** Seal and send one inner frame. `false` when it could not go out. */
  private sendInner(frame: RelayWebFrame | RelayFeaturesFrame): boolean {
    const text = encodeRelayFrame(frame);
    return text !== null && this.sendText(text);
  }

  /** Seal and send one inner frame's text. `false` when it could not go out. */
  private sendText(text: string): boolean {
    if (this.current.state !== 'open') return false;
    const sealed = this.current.channel.seal(text);
    if (!sealed) return false;
    this.options.socket.send(encodeRelayFrame(sealed)!);
    return true;
  }

  private receive(data: unknown, isBinary: boolean): void {
    if (this.current.state === 'closed') return;
    // The protocol is text frames only.
    if (isBinary) {
      this.close(1003);
      return;
    }
    const text =
      typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : '';
    switch (this.current.state) {
      case 'hello':
        return this.answer(text);
      case 'finishing':
        return this.finish(this.current.pending, text);
      case 'open':
        return this.serve(this.current.channel, text);
    }
  }

  private answer(helloText: string): void {
    const { signer, computer, versions } = this.options;
    const answered = answerHello(
      helloText,
      computer.computerId,
      { sign: (data) => Buffer.from(signer.sign(data)), origin: signer.origin },
      versions ?? SESSION_RELAY_VERSIONS
    );
    if (!answered.ok) {
      logger.warn('[HubRelay] A computer sent a hello that could not be answered');
      this.close(1008);
      return;
    }
    this.options.socket.send(encodeRelayFrame(answered.answer)!);
    if (!answered.pending) {
      logger.warn('[HubRelay] A computer speaks no relay version this hub does');
      this.close(1000);
      return;
    }
    // `answerHello` parsed this same text already; read what it said from it.
    this.hello = decodeRelayFrame(helloText, RelayHelloFrameSchema) ?? this.hello;
    this.current = { state: 'finishing', pending: answered.pending };
  }

  private finish(pending: PendingHubChannel, text: string): void {
    const sealed = decodeRelayFrame(text, RelaySealedFrameSchema);
    const channel = sealed ? pending.acceptFinish(sealed, this.options.computer.computerKey) : null;
    if (!channel) {
      logger.warn('[HubRelay] A computer could not prove itself; closing');
      this.close(1008);
      return;
    }
    if (this.handshakeTimer) clearTimeout(this.handshakeTimer);
    this.handshakeTimer = null;
    this.current = { state: 'open', channel };
    this.agent = AgentComputerLink.open(this.options, this.hello, (t) => this.sendText(t), this);
    // The features frame goes first, so the computer can refuse it anywhere else.
    if (this.agent?.featuresFrame) this.sendInner(this.agent.featuresFrame);
    this.heardFromComputer();
    // Nothing more goes out until the home makes it its computer's live one
    // (`live`, from `onOpen`). A connection nobody decides about is live now.
    if (!this.options.onOpen) this.live();
    logger.info('[HubRelay] A linked computer connected');
    this.options.onOpen?.(this);
  }

  private serve(channel: RelayChannel, text: string): void {
    const sealed = decodeRelayFrame(text, RelaySealedFrameSchema);
    const inner = sealed ? channel.open(sealed) : null;
    const read = inner === null ? null : this.read(inner);
    if (read?.kind === 'answered') {
      this.heardFromComputer();
      return;
    }
    if (read?.kind === 'close' && read.reason) {
      const why = read.reason === 'refusals' ? 'sent too many refused calls' : 'was refused';
      logger.warn(`[HubRelay] A computer ${why}; closing`);
      this.close(1008);
      return;
    }
    const frame = read?.kind === 'frame' ? read.frame : null;
    if (!frame) {
      logger.warn('[HubRelay] A frame from a computer failed to open; closing');
      this.close(1008);
      return;
    }
    this.heardFromComputer();
    switch (frame.type) {
      case 'heartbeat':
        // Liveness only. Never answered, or two ends would echo forever.
        return;
      case 'result':
      case 'error': {
        const pending = this.requests.get(frame.id);
        if (!pending) {
          // The computer refuses a stream it never opened (a bad or duplicate
          // id) with an `error` naming the opening request, not a `stream.end`.
          const streamId = frame.type === 'error' ? this.streamByRequest.get(frame.id) : undefined;
          const stream = streamId === undefined ? null : this.forgetStream(streamId);
          stream?.onEnd(frame.type === 'error' ? frame.error : undefined);
          return;
        }
        this.requests.delete(frame.id);
        clearTimeout(pending.timer);
        if (frame.type === 'error') {
          pending.resolve({ ok: false, error: frame.error });
          return;
        }
        const body = pending.parse(frame.body);
        pending.resolve(
          body === null ? { ok: false, error: RELAY_BAD_ANSWER } : { ok: true, body }
        );
        return;
      }
      case 'stream.frame':
        this.streams.get(frame.streamId)?.onFrame(frame.frame);
        return;
      case 'stream.end': {
        this.forgetStream(frame.streamId)?.onEnd(frame.error);
        return;
      }
    }
  }

  /** Decode one opened frame: by the agent-computer path when there is one, else as today. */
  private read(inner: string): ReturnType<AgentComputerLink['read']> {
    if (this.agent) return this.agent.read(inner);
    const frame = decodeRelayFrame(inner, RelayComputerFrameSchema);
    return frame ? { kind: 'frame', frame } : { kind: 'close' };
  }

  /** Stop tracking a stream; returns it when it was open. */
  private forgetStream(streamId: string): OpenStream | null {
    const stream = this.streams.get(streamId);
    if (!stream) return null;
    this.streams.delete(streamId);
    this.streamByRequest.delete(stream.requestId);
    return stream;
  }

  /** Any frame from the computer restarts the silence watchdog. */
  private heardFromComputer(): void {
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = unref(
      setTimeout(() => {
        logger.warn('[HubRelay] A computer went silent; closing');
        this.close(1001);
      }, HUB_RELAY_SILENCE_TIMEOUT_MS)
    );
  }

  /** The socket is gone: stop the timers and end everything that waited on it. */
  private ended(): void {
    if (this.current.state === 'closed') return;
    this.current = { state: 'closed' };
    if (this.handshakeTimer) clearTimeout(this.handshakeTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.handshakeTimer = this.heartbeatTimer = this.silenceTimer = null;
    const requests = [...this.requests.values()];
    const streams = [...this.streams.values()];
    this.requests.clear();
    this.streams.clear();
    this.streamByRequest.clear();
    for (const pending of requests) {
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, error: RELAY_COMPUTER_OFFLINE });
    }
    for (const stream of streams) this.quietly(() => stream.onEnd(RELAY_COMPUTER_OFFLINE));
    this.quietly(() => this.options.onClose?.(this));
  }

  /** Run a caller's callback so that its throw cannot stop the cleanup. */
  private quietly(body: () => void): void {
    try {
      body();
    } catch (error) {
      logger.warn('[HubRelay] A relay callback threw', { error: (error as Error).name });
    }
  }

  /** Wrap a socket listener so that nothing it does can throw into `ws`. */
  private guarded<A extends unknown[]>(body: (...args: A) => void): (...args: A) => void {
    return (...args: A): void => {
      try {
        body(...args);
      } catch (error) {
        logger.warn('[HubRelay] A computer connection hit an error', {
          error: (error as Error).name,
        });
        this.close(1011);
      }
    };
  }
}

/** Let a timer never hold the process open on its own. */
function unref<T extends ReturnType<typeof setTimeout>>(timer: T): T {
  (timer as { unref?: () => void }).unref?.();
  return timer;
}
