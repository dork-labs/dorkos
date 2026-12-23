/**
 * The computer's side of the session relay connection (B2, DOR-2945): dial the
 * hub this computer pinned, prove both ends ({@link finishComputerHandshake}),
 * then pass each request to the relay's request server and send its answers
 * back, sealed.
 *
 * - A `computer` pin dials on DorkOS Cloud's `viewer_open`, and closes
 *   {@link SESSION_RELAY_IDLE_CLOSE_MS} after the hub last reported no viewers
 *   (or after the handshake, until the first report), so a hub can sleep.
 * - An `agent-computer` pin dials at boot ({@link RelayDialer.keepUp}), again
 *   after every drop on the backoff of `dialer/relay-backoff.ts`, and never closes for
 *   idleness (spec `space-computer-contract` §4.3). Nothing the home or the
 *   network answers stops it; only a change on this computer does.
 * - Every way in reads the same facts (`dialable`): the pin, and an owner
 *   account (ADR 261015-042933 rule 5, `exposure-guard.ts`). It dials only the
 *   pinned origin and `dialPath`, as `wss://` (or `ws://` only where the
 *   signed pipe allows, `relayDialUrl`), with the pinned relay secret;
 *   at most one connection at a time, which a second dial joins.
 * - Nothing is served before the hub has proved itself and the `finish` has
 *   gone out. A frame that fails to open, parse or verify ends the connection,
 *   as does 90 seconds of silence. It names every feature its server serves in
 *   `hello`, unfiltered (`wire-clients/hub-features.ts` reads the rest).
 *
 * @module services/core/session-relay/relay-dialer
 */
import type { KeyObject } from 'node:crypto';
import type { RemoteCommandOutcome } from '@dork-labs/cloud-api';
import type { RelayCall } from '@dorkos/shared/session-relay-agent-computer';
import { relayDialUrl } from '@dorkos/shared/wire/link';
import type { AgentComputerFeature } from '@dorkos/shared/wire/features';
import {
  RelaySealedFrameSchema,
  SESSION_RELAY_IDLE_CLOSE_MS,
  decodeRelayFrame,
  encodeRelayFrame,
  type RelayComputerFrame,
  type RelayError,
} from '@dorkos/shared/session-relay';
import { logger } from '../../../lib/logger.js';
import {
  finishComputerHandshake,
  startComputerHandshake,
  type ComputerHandshake,
  type RelayChannel,
} from './channel.js';
import type { RelayPin } from './pin-store.js';
import type { RelayHomeProblem } from './dialer/relay-backoff.js';
import type { RelayDialerDeps, RelaySocket } from './dialer/relay-dialer-types.js';
import { drained } from './dialer/relay-drain.js';
import { serveFromStore } from './dialer/relay-served.js';
import { RELAY_BACKLOGGED, RELAY_FRAME_TOO_LARGE } from './relay-errors.js';
import {
  RelayKeepUp,
  handshakeFailure,
  relayProblemLine,
  unrefTimer,
} from './dialer/relay-keep-up.js';
import {
  HubFeatureLink,
  RELAY_HUB_OFFLINE,
  helloFeatures,
  type RelayCallOutcome,
} from './wire-clients/hub-features.js';

/** How long the hub has to answer `hello` before the dial is dropped. */
export const RELAY_HANDSHAKE_TIMEOUT_MS = 15_000;

/**
 * How long the computer waits for any frame from the hub before it treats the
 * connection as dead. The hub sends a heartbeat at least every 30 seconds, so
 * this is three missed beats: a half-open connection (a sleeping laptop, a NAT
 * that dropped it) is noticed and the next dial starts afresh.
 */
export const RELAY_SILENCE_TIMEOUT_MS = 90_000;

/** The most a stream may leave in the send buffer; past it the hub is behind, and it ends. */
export const RELAY_SEND_BUFFER_MAX_BYTES = 8 * 1024 * 1024;

/** After a dial fails, how long `viewer_open` is ignored before dialing again. */
export const RELAY_REDIAL_BACKOFF_MS = 15_000;

type State =
  | { state: 'idle' }
  /** `failure` is what this dial shows as if it ends before the hub proves itself. */
  | { state: 'dialing'; socket: RelaySocket; failure: RelayHomeProblem; role: RelayPin['role'] }
  | {
      state: 'open';
      socket: RelaySocket;
      channel: RelayChannel;
      link: HubFeatureLink;
      role: RelayPin['role'];
    };

/** One computer's relay connection to its hub. */
export class RelayDialer {
  private current: State = { state: 'idle' };
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  private silenceTimer: ReturnType<typeof setTimeout> | null = null;
  /** No `viewer_open` dial before this time, after a failure. */
  private redialAfter = 0;
  /** Chats of this computer open on the hub, as it last reported; 0 when not connected. */
  private viewerCount = 0;
  /** Whether an agent-computer pin is kept up, and its redial: {@link keepUp}, {@link close}. */
  private readonly keep: RelayKeepUp;

  /**
   * Hold the dialer's dependencies.
   *
   * @param deps - See {@link RelayDialerDeps}.
   */
  constructor(private readonly deps: RelayDialerDeps) {
    const clock = { now: () => this.now(), random: deps.random ?? Math.random };
    this.keep = new RelayKeepUp(
      clock,
      (refusal) => deps.onHomeProblem?.(refusal),
      () => deps.onRefusedDial?.()
    );
  }

  /**
   * Act on a `viewer_open` command: dial the pinned hub unless already
   * connected. Never throws; the answer is the command's outcome.
   *
   * @param expiresAt - The command's `expiresAt`; past it, the command is ignored.
   */
  onViewerOpen(expiresAt: string): RemoteCommandOutcome {
    const now = this.now();
    // Fails closed: an expiry that does not parse is treated as passed.
    if (!(Date.parse(expiresAt) > now)) return 'ignored';
    const pin = this.dialable();
    if (pin === 'no-pin') return 'ignored';
    if (pin === 'no-owner') return 'refused:no-owner';
    if (this.current.state !== 'idle') return 'applied';
    if (now < this.redialAfter) return 'ignored';
    return this.dialPinned(pin) ? 'applied' : 'failed';
  }

  /**
   * Keep an agent-computer pin connected: dial now unless already connected or
   * dialing, and again after every drop. Called at boot and whenever the pin
   * or a switch may have changed. Takes nothing: it reads the same facts as
   * every other way in, and does nothing for a `computer` pin.
   */
  keepUp(): void {
    const pin = this.keptUpPin();
    if (!pin) return this.keep.stop();
    this.keep.start();
    if (this.current.state === 'idle' && !this.dialPinned(pin)) this.keep.stop();
  }

  /** Why the last dial failed, or `null` once a connection has proved itself. */
  get homeProblem(): RelayHomeProblem | null {
    return this.keep.homeProblem;
  }

  /** Whether a connection is open and proved. */
  get connected(): boolean {
    return this.current.state === 'open';
  }

  /** Chats of this computer open on the hub, as it last reported; 0 when not connected. */
  get viewers(): number {
    return this.viewerCount;
  }

  /** The agent-computer features this computer and its hub both named; empty when not connected. */
  get agreedFeatures(): readonly AgentComputerFeature[] {
    return this.current.state === 'open' ? this.current.link.agreed : [];
  }

  /**
   * Make one call to the hub. A call whose feature the hub did not agree to is
   * refused here, never sent. Never rejects.
   *
   * @param call - The call.
   * @param signal - Give it up; the hub is told when it agreed `call.cancel`.
   */
  call(call: RelayCall, signal?: AbortSignal): Promise<RelayCallOutcome> {
    const current = this.current;
    if (current.state !== 'open') return Promise.resolve({ ok: false, error: RELAY_HUB_OFFLINE });
    return current.link.call(call, undefined, signal);
  }

  /** End the connection, if any. Called at shutdown and when the pin is removed. */
  close(): void {
    this.keep.forget();
    if (this.current.state !== 'idle') this.current.socket.close(1000, 'closing');
    this.reset();
  }

  /** The pin, or why there is none to dial: the one check every way in reaches. */
  private dialable(): RelayPin | 'no-pin' | 'no-owner' {
    const pin = this.deps.readPin();
    if (!pin) return 'no-pin';
    return this.deps.ownerExists() ? pin : 'no-owner';
  }

  /** The pin {@link keepUp} and the redial dial: a dialable one that says `agent-computer`. */
  private keptUpPin(): RelayPin | null {
    const pin = this.dialable();
    return typeof pin !== 'string' && pin.role === 'agent-computer' ? pin : null;
  }

  /** Read the key and dial; `false` when the key cannot be read. */
  private dialPinned(pin: RelayPin): boolean {
    try {
      // Read first, so an unreadable key fails the dial, not a socket listener.
      this.dial(pin, this.deps.computerKey());
      return true;
    } catch (error) {
      logger.warn('[SessionRelay] Could not dial the hub', { error: (error as Error).name });
      this.failed();
      return false;
    }
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private dial(pin: RelayPin, computerKey: KeyObject): void {
    // All its server serves (§4.1), and what it reports itself with (W7): the home uses only the overlap.
    const reads = this.deps.reads?.features() ?? [];
    const agents = this.deps.agents?.features() ?? [];
    const rules = [this.deps.rules, this.deps.turns].flatMap((store) => store?.features() ?? []);
    const served = this.deps.server.features();
    const features = helloFeatures(served, pin.role, this.deps.report, reads, agents, rules);
    // `wss:`, or `ws:` only for a pipe its signed link allows (§4.7); else never dialled.
    const url = relayDialUrl(pin);
    if (url === null) throw new Error('The pinned home origin is not one this pin may dial');
    const handshake = startComputerHandshake(pin.computerId, features, this.deps.appVersion);
    const socket = this.deps.connect(url, { Authorization: `Bearer ${pin.relaySecret}` });
    this.current = { state: 'dialing', socket, failure: 'unreachable', role: pin.role };

    // A throw inside a socket listener would escape into the process, so
    // every listener body is guarded: anything unexpected drops this socket.
    const guarded =
      <A extends unknown[]>(body: (...args: A) => void) =>
      (...args: A): void => {
        try {
          body(...args);
        } catch (error) {
          logger.warn('[SessionRelay] The relay connection hit an error', {
            error: (error as Error).name,
          });
          this.drop(socket);
        }
      };
    socket.on(
      'open',
      guarded(() => socket.send(handshake.helloText))
    );
    socket.on(
      'message',
      guarded((data: unknown, isBinary?: boolean) =>
        this.receive(socket, pin, handshake, computerKey, features, data, isBinary === true)
      )
    );
    socket.on(
      'close',
      guarded(() => this.ended(socket))
    );
    // An answer before the hub's proof only names what this dial shows.
    socket.on('refused', (status: number) => {
      if (this.current.state !== 'dialing' || this.current.socket !== socket) return;
      if (status === 401 || status === 409) this.current.failure = 'unrecognised';
      if (status === 401 || status === 409) this.deps.onRekeyNeeded?.(status); // relay-rekey.ts
    });
    socket.on(
      'error',
      guarded((error: Error) => {
        // A failed dial is named once it ends; a live connection's error is logged here.
        if (this.current.state === 'open' && this.current.socket === socket) {
          logger.warn('[SessionRelay] The relay connection failed', { error: error.name });
        }
        this.drop(socket);
      })
    );
    this.handshakeTimer = unrefTimer(
      setTimeout(() => {
        if (this.current.state === 'dialing' && this.current.socket === socket) this.drop(socket);
      }, RELAY_HANDSHAKE_TIMEOUT_MS)
    );
  }

  private receive(
    socket: RelaySocket,
    pin: RelayPin,
    handshake: ComputerHandshake,
    computerKey: KeyObject,
    features: readonly string[],
    data: unknown,
    isBinary: boolean
  ): void {
    const current = this.current;
    if (current.state === 'idle' || current.socket !== socket) return;
    // The protocol is text frames only; a binary frame ends the connection.
    if (isBinary) {
      this.drop(socket);
      return;
    }
    const text =
      typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : '';

    if (current.state === 'dialing') {
      const finished = finishComputerHandshake(handshake, text, {
        hubOrigin: pin.hubOrigin,
        hubKey: pin.hubKey,
        computerKey,
      });
      if (!finished.ok) {
        current.failure = handshakeFailure(finished.reason);
        this.failed();
        this.drop(socket);
        return;
      }
      this.clearHandshakeTimer();
      socket.send(encodeRelayFrame(finished.finish)!);
      this.current = {
        state: 'open',
        socket,
        channel: finished.channel,
        link: new HubFeatureLink(features, pin.role, {
          send: (text) => this.sendText(socket, text),
          report: this.deps.report?.() ?? null,
          onAccepted: () => this.keep.accepted(),
          onRenewals: (renewals) => this.deps.rules?.renew(renewals),
        }),
        role: pin.role,
      };
      this.redialAfter = 0;
      this.keep.proved();
      this.startIdleTimer();
      this.heardFromHub(socket);
      logger.info('[SessionRelay] Connected to this computer’s home');
      this.reportLinkState();
      return;
    }

    const sealed = decodeRelayFrame(text, RelaySealedFrameSchema);
    const inner = sealed ? current.channel.open(sealed) : null;
    const read = inner === null ? null : current.link.read(inner);
    if (!read || read.kind === 'close') {
      logger.warn('[SessionRelay] A frame from the hub failed to open; closing the relay');
      this.drop(socket);
      return;
    }
    this.heardFromHub(socket);
    // A backstop for "removing the pin turns the relay off": recheck the pin
    // (none while paused or switched off) and the owner on every frame, not
    // only at the dial, so no request is served once either is gone.
    if (!this.deps.readPin() || !this.deps.ownerExists()) {
      this.close();
      return;
    }
    if (read.kind === 'handled') return;
    if (read.kind === 'reply') {
      this.emit(socket, read.frame);
      return;
    }
    if (read.kind === 'read') {
      const emit = (out: RelayComputerFrame) => this.emit(socket, out);
      const open = () => this.current.state === 'open' && this.current.socket === socket;
      this.deps.reads?.handle(read.frame, emit, () => drained(socket, open));
      return;
    }
    if (read.kind === 'agents' || read.kind === 'rules' || read.kind === 'turn') {
      serveFromStore(read, this.deps, (out) => this.emit(socket, out));
      return;
    }
    const frame = read.frame;
    switch (frame.type) {
      case 'viewers':
        if (frame.count === 0) this.startIdleTimer();
        else this.clearIdleTimer();
        if (frame.count !== this.viewerCount) {
          this.viewerCount = frame.count;
          this.reportLinkState();
        }
        return;
      case 'heartbeat':
        this.emit(socket, { type: 'heartbeat' });
        return;
      default:
        if (frame.type === 'request' && frame.device) {
          const device = frame.device;
          this.tell(() => this.deps.onDevice?.(device));
        }
        if (frame.type === 'stream.close') this.deps.reads?.stop(frame.streamId);
        this.deps.server.handle(frame, (out) => this.emit(socket, out));
    }
  }

  /** Seal and send one frame, if this socket is still the open one. */
  private emit(socket: RelaySocket, frame: RelayComputerFrame): void {
    const current = this.current;
    if (current.state !== 'open' || current.socket !== socket) return;
    // A hub that stops reading must not grow this side's send buffer without
    // bound: past the ceiling a stream ends, and the page reopens it from its
    // cursor once the link drains.
    if (frame.type === 'stream.frame' && socket.bufferedAmount > RELAY_SEND_BUFFER_MAX_BYTES) {
      this.endStream(socket, frame.streamId, RELAY_BACKLOGGED);
      return;
    }
    const text = encodeRelayFrame(frame);
    if (text !== null && this.sendText(socket, text)) return;
    // Too large to send. A request answer becomes an error the hub can show;
    // a stream frame is dropped and the stream ended.
    if (frame.type === 'result') {
      this.emit(socket, {
        type: 'error',
        id: frame.id,
        ok: false,
        error: { status: 500, code: 'internal', message: 'The answer was too large to relay.' },
      });
    } else if (frame.type === 'stream.frame') {
      this.endStream(socket, frame.streamId, RELAY_FRAME_TOO_LARGE);
    }
  }

  /** Seal and send one inner frame's text, if this socket is still the open one. */
  private sendText(socket: RelaySocket, text: string): boolean {
    const current = this.current;
    if (current.state !== 'open' || current.socket !== socket) return false;
    const sealed = current.channel.seal(text);
    if (!sealed) return false;
    socket.send(encodeRelayFrame(sealed)!);
    return true;
  }

  /** End one stream on both sides: the server stops it and tells the hub once. */
  private endStream(socket: RelaySocket, streamId: string, error: RelayError): void {
    if (!this.deps.server.endStream(streamId, error)) {
      this.deps.reads?.stop(streamId);
      this.emit(socket, { type: 'stream.end', streamId, error });
    }
  }

  private startIdleTimer(): void {
    this.clearIdleTimer();
    // An agent computer never closes for idleness (spec §4.3, signed by Security).
    if (this.current.state === 'open' && this.current.role === 'agent-computer') return;
    this.idleTimer = unrefTimer(
      setTimeout(() => {
        logger.info('[SessionRelay] No viewers left; closing the relay so the hub can sleep');
        this.close();
      }, SESSION_RELAY_IDLE_CLOSE_MS)
    );
  }

  /** Any frame from the hub restarts the silence watchdog. */
  private heardFromHub(socket: RelaySocket): void {
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = unrefTimer(
      setTimeout(() => {
        if (this.current.state === 'idle' || this.current.socket !== socket) return;
        logger.warn('[SessionRelay] The hub went silent; closing the relay');
        this.drop(socket);
      }, RELAY_SILENCE_TIMEOUT_MS)
    );
  }

  /** A dial failed: wait a little before the next one. */
  private failed(): void {
    this.redialAfter = this.now() + RELAY_REDIAL_BACKOFF_MS;
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private clearHandshakeTimer(): void {
    if (this.handshakeTimer) clearTimeout(this.handshakeTimer);
    this.handshakeTimer = null;
  }

  /** Close this socket and forget it. */
  private drop(socket: RelaySocket): void {
    socket.close(1008, 'relay closed');
    this.ended(socket);
  }

  /**
   * The socket closed or was dropped: forget it if it was ours, and stop its
   * streams. A dial that failed, or a copy the home refused, says why: for an
   * agent-computer pin once per run through the keep-up state, which also
   * dials again after the backoff's wait; for a `computer` pin in the log.
   */
  private ended(socket: RelaySocket): void {
    const before = this.current;
    if (before.state === 'idle' || before.socket !== socket) return;
    this.reset();
    const failed = before.state === 'dialing' ? before : null;
    if (failed && failed.role !== 'agent-computer') logger.warn(relayProblemLine(failed.failure));
    const copy = before.state === 'open' && before.link.duplicate ? 'duplicate' : null;
    this.keep.ended(failed?.role === 'agent-computer' ? failed.failure : copy, () => {
      const pin = this.current.state === 'idle' ? this.keptUpPin() : null;
      if (this.current.state === 'idle' && !(pin && this.dialPinned(pin))) this.keep.stop();
    });
  }

  private reset(): void {
    const wasOpen = this.current.state === 'open';
    if (this.current.state === 'open') this.current.link.closeAll();
    this.current = { state: 'idle' };
    this.clearIdleTimer();
    this.clearHandshakeTimer();
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = null;
    this.viewerCount = 0;
    if (wasOpen) {
      this.deps.server.closeAll();
      this.deps.reads?.closeAll();
      this.reportLinkState();
    }
  }

  /** Tell the presence tracker where the connection stands. */
  private reportLinkState(): void {
    this.tell(() =>
      this.deps.onLinkState?.({ connected: this.connected, viewers: this.viewerCount })
    );
  }

  /** Run a listener's callback; its throw is logged, never the connection's end. */
  private tell(body: () => void): void {
    try {
      body();
    } catch (error) {
      logger.warn('[SessionRelay] A relay listener failed', { error: (error as Error).name });
    }
  }
}
