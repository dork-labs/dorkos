/**
 * The home's half of the agent-computer channel (spec `space-computer-contract`
 * §4.1, steps W1 and W7): the `features` frame, the agreed set, the computer's
 * status, and the calls a connection serves or refuses while it stays open.
 *
 * A connection takes this path only when all of these hold:
 *
 * - the home's own record says the computer is an agent computer (`role`),
 *   never anything the computer sent;
 * - the `remoteComputers.enabled` experiment is on (`agentComputers`).
 *
 * Otherwise nothing here runs and the connection is today's: frames decode
 * with `RelayComputerFrameSchema`, and a `call` closes it.
 *
 * On this path the home sends one sealed `features` frame, first, and only when
 * the computer's `hello` named an agent-computer feature. It fixes the agreed
 * set once, for the life of the connection: the intersection of both signed
 * lists. It decodes every frame with `AgentComputerFrameSchema` and never falls
 * back to a looser schema. Then:
 *
 * - **A status** is taken at once, on arrival, by the home's shared view
 *   (`computer-status/home-computers.ts`): it never waits behind a call, held
 *   or not.
 * - **A dial that agreed `computer.status.runs` and is not live yet** may send
 *   only its status (and heartbeats). Any other frame, a status it cannot read
 *   included, gets the fixed refusal or none and closes it. It touches neither
 *   the computer's calls nor its refusal count.
 * - **A call** is admitted in the order it arrived, per computer
 *   (`computer-status/computer-calls.ts`): the agreed set, the per-computer cap
 *   of `AGENT_COMPUTER_MAX_INFLIGHT_CALLS` for the capped calls, then the
 *   server's own policy. Its work runs outside that order.
 * - **A `cancel`** aborts the named call's signal, only from the connection it
 *   came on or another of the same boot; the call is still answered.
 * - **A repeat** of a `tools.call` still running from the same boot joins it
 *   and is answered with the same answer on the connection it came on (W12).
 *   Any other repeat of a running id is refused.
 *
 * A call outside the agreed set, one it cannot read, or one past the cap is a
 * protocol refusal: answered with a refusing `call.result` while the
 * connection stays up, and counted per computer; past `HOME_MAX_REFUSALS` in
 * `HOME_REFUSAL_WINDOW_MS` the connection closes. A refusal by the server's
 * policy is answered the same way and never counted. A report it cannot read
 * that may be an outside mark is counted too, but served
 * (`records-receiver/unread-mark.ts`, W20). Any other frame it cannot read
 * closes the connection, as today.
 *
 * @module services/core/hub-relay/agent-computer-hello
 */
import {
  AgentComputerFrameSchema,
  encodeRelayCallResultFrame,
  missingRelayCallFeature,
  readRelayCallId,
  relayCallRefusalFrame,
  type RelayCall,
  type RelayFeaturesFrame,
} from '@dorkos/shared/session-relay-agent-computer';
import {
  decodeRelayFrame,
  encodeRelayFrame,
  type RelayComputerFrame,
  type RelayError,
} from '@dorkos/shared/session-relay';
import {
  agreedAgentComputerFeatures,
  homeFeaturesFrameFor,
  wireFeatureRefusal,
  type AgentComputerFeature,
} from '@dorkos/shared/wire/features';
import { WIRE_REPORT_SOON } from '@dorkos/shared/wire/records';
import { wireToolsFieldOutsideAgreed } from '@dorkos/shared/wire/tools';
import { COMPUTER_STATUS_REFUSED } from '@dorkos/shared/wire/status';
import type { ComputerRole } from '@dorkos/shared/wire/link';
import { logger } from '../../../lib/logger.js';
import type { ChannelEnd } from './hub-relay-registry.js';
import { isCappedCall } from './computer-status/computer-calls.js';
import { saysAskAgainSoon } from './records-receiver/index.js';
import { unreadMarkFrame } from './records-receiver/unread-mark.js';
import {
  homeComputers,
  type ComputerHello,
  type HomeComputers,
} from './computer-status/home-computers.js';

/**
 * The refusal limits, for the agent computer tests that pass them.
 *
 * @internal Exported for testing.
 */
export { HOME_MAX_REFUSALS, HOME_REFUSAL_WINDOW_MS } from './computer-status/computer-calls.js';

/** A call past `AGENT_COMPUTER_MAX_INFLIGHT_CALLS` for this computer, on any of its connections. */
const TOO_MANY_CALLS: RelayError = {
  status: 429,
  code: 'rate_limited',
  message: 'Too many calls at once. Wait for one to finish.',
};

/** A call whose id is still running. */
const ALREADY_RUNNING: RelayError = {
  status: 409,
  code: 'conflict',
  message: 'A call with that id is still running.',
};

/** A served call failed on the home: the computer's tool fails with this. */
const CALL_FAILED: RelayError = {
  status: 500,
  code: 'internal',
  message: 'DorkOS could not answer that call.',
};

/** A report whose answer is still being looked up: the computer sends it again soon. */
const CALL_ASK_SOON: RelayError = { ...CALL_FAILED, status: 503, code: WIRE_REPORT_SOON };

/** The calls this home serves. Its features are the only ones it names. */
export interface HomeCallServer {
  /** The agent-computer features served; the home's `features` frame names these and nothing else. */
  readonly features: readonly AgentComputerFeature[];
  /**
   * The server's own policy for one call, run in arrival order after the
   * channel's checks: a refusal, or `null` to serve it. Never counted as a
   * protocol refusal.
   */
  admit?(call: RelayCall): RelayError | null | Promise<RelayError | null>;
  /**
   * Answer one call. The body is checked before it is sent. `signal` aborts on
   * `cancel`. `caller` is the computer the home's own record says this is.
   */
  serve(call: RelayCall, signal: AbortSignal, caller: CallCaller): Promise<unknown>;
}

/** Who a call came from, from the home's own record of the computer: never from the call. */
interface CallCaller {
  /** Its computer record's id, `dork:host:` and a ULID; `undefined` when it has none. */
  hostId: string | undefined;
  /** The boot the connection's first status named; `null` before one (W12). */
  bootId: string | null;
  /** The call's own id, made on the computer (W12: with the boot, what keys a stored answer). */
  callId: string;
  /** The features both sides named on this connection (W12: which answer fields may go back). */
  agreed: readonly AgentComputerFeature[];
  /** Take one of the computer's held places while the call waits on a person; `false` when all are taken (W12). */
  hold: () => boolean;
}

/** What a connection is told about the agent-computer path. */
export interface AgentComputerHomeOptions {
  /**
   * What the home's record says this computer is; `computer` when not given.
   * The endpoint reads it from the record the dial's secret matched
   * (`recordedConnection`); it never comes from `hello`.
   */
  role?: ComputerRole;
  /** Whether the `remoteComputers.enabled` experiment is on, read once when the computer proves itself. */
  agentComputers?: () => boolean;
  /** The calls this home serves. */
  calls?: HomeCallServer;
  /** The home's record of the computer: where a served call's caller comes from. */
  computer?: { hostId?: string };
  /** This home's view of its computers; the live one when not given. */
  home?: HomeComputers;
}

/** What one opened inner frame from an agent computer comes to. */
export type AgentComputerRead =
  | { kind: 'frame'; frame: RelayComputerFrame }
  | { kind: 'answered' }
  /**
   * Close; `refusals` when the computer passed `HOME_MAX_REFUSALS`, `refused`
   * when its status was refused (answered already).
   */
  | { kind: 'close'; reason?: 'refusals' | 'refused' };

/** One agent computer's connection, as far as the hello, its status and its calls go. */
export class AgentComputerLink {
  /** The features both sides named, fixed when the computer proved itself. */
  readonly agreed: readonly AgentComputerFeature[];
  /** The frame to send first, or `null` when the computer named no agent-computer feature. */
  readonly featuresFrame: RelayFeaturesFrame | null;
  /** Whether both sides agreed `computer.status.runs`. */
  readonly reportsRuns: boolean;
  /** Whether both sides agreed `computer.status.refusals` (W6). */
  readonly reportsRefusals: boolean;
  /** The boot the connection's first status named; `null` before one. */
  bootId: string | null = null;
  /** The digest of the boot key the connection's first status named; `null` before one. */
  bootKeyDigest: string | null = null;
  /** When the connection's last accepted status arrived, on the home's steady clock. */
  statusAt: number | null = null;
  private readonly home: HomeComputers;

  /**
   * The link for a connection that just proved itself, or `null` when the
   * connection takes today's path.
   *
   * @param options - The connection's options.
   * @param hello - What the computer's signed `hello` said.
   * @param send - Seal and send one inner frame's text; `false` when it could not go out.
   * @param end - The connection itself.
   */
  static open(
    options: AgentComputerHomeOptions,
    hello: ComputerHello,
    send: (text: string) => boolean,
    end: ChannelEnd
  ): AgentComputerLink | null {
    if ((options.role ?? 'computer') !== 'agent-computer') return null;
    if (options.agentComputers?.() !== true) return null;
    return new AgentComputerLink(options, hello, send, end);
  }

  private constructor(
    private readonly options: AgentComputerHomeOptions,
    readonly hello: ComputerHello,
    private readonly send: (text: string) => boolean,
    private readonly end: ChannelEnd
  ) {
    const home: readonly AgentComputerFeature[] = options.calls?.features ?? [];
    this.featuresFrame = homeFeaturesFrameFor(hello.features, home);
    this.agreed = this.featuresFrame ? agreedAgentComputerFeatures(hello.features, home) : [];
    this.reportsRuns = this.agreed.includes('computer.status.runs');
    this.reportsRefusals = this.agreed.includes('computer.status.refusals');
    this.home = options.home ?? homeComputers;
    this.home.registry.noteLink(end, this);
  }

  /**
   * Read one opened inner frame. A frame the chat operations use comes back
   * for the connection to handle; a status, a call or a `cancel` is taken here.
   *
   * @param inner - The opened inner frame's text.
   */
  read(inner: string): AgentComputerRead {
    let frame = decodeRelayFrame(inner, AgentComputerFrameSchema);
    // A dial that reports its runs and is not live yet may send its status
    // and heartbeats, nothing else. Anything else, a status it cannot read
    // included, closes it without touching the computer's counts.
    if (this.reportsRuns && !this.home.registry.isLive(this.end)) {
      if (frame?.type === 'heartbeat') return { kind: 'frame', frame };
      if (frame?.type === 'call' && frame.call.op === 'computer.status') {
        return this.status(frame.id, frame.call);
      }
      const id = frame === null ? readRelayCallId(inner) : null;
      return id === null ? { kind: 'close', reason: 'refused' } : this.refuseCopy(id);
    }
    if (frame === null) {
      // Only a call is answered rather than closed on, and its refusal names
      // nothing from it but the id it is answering.
      const id = readRelayCallId(inner);
      if (id === null) return { kind: 'close' };
      // Except an outside mark: the home takes it as one it cannot read (W20).
      frame = unreadMarkFrame(id, inner, this.bootId);
      if (frame === null) return this.refuse(id, wireFeatureRefusal());
      // Counted all the same, so a flood of them still closes the connection.
      if (this.home.calls.refused(this.end.computerId))
        return { kind: 'close', reason: 'refusals' };
    }
    if (frame.type === 'cancel') {
      if (!this.agreed.includes('call.cancel')) return this.counted();
      this.home.calls.cancel(this.end.computerId, frame.id, this.caller());
      return { kind: 'answered' };
    }
    if (frame.type !== 'call') return { kind: 'frame', frame };
    // A call outside the agreed set, or one carrying a field whose feature was not agreed (W12).
    const missing =
      missingRelayCallFeature(this.agreed, frame.call) ??
      wireToolsFieldOutsideAgreed(frame.call, this.agreed);
    if (missing !== null) return this.refuse(frame.id, wireFeatureRefusal(missing));
    if (frame.call.op === 'computer.status') return this.status(frame.id, frame.call);
    this.serve(frame.id, frame.call);
    return { kind: 'answered' };
  }

  /** This connection and the boot it named: who a call or a `cancel` came from. */
  private caller(): { end: ChannelEnd; bootId: string | null } {
    return { end: this.end, bootId: this.bootId };
  }

  /** Take a status at once: answered, refused as a protocol refusal, or refused and closed. */
  private status(
    id: string,
    call: Extract<RelayCall, { op: 'computer.status' }>
  ): AgentComputerRead {
    const outcome = this.home.takeStatus(this.end, this, id, call);
    if (outcome.kind === 'protocol') return this.refuse(id, outcome.error);
    if (outcome.kind === 'refused') return this.refuseCopy(id);
    return this.answer(id, call, outcome.body);
  }

  /** The one fixed refusal, then close: counted nowhere. */
  private refuseCopy(id: string): AgentComputerRead {
    this.send(encodeRelayFrame(relayCallRefusalFrame(id, COMPUTER_STATUS_REFUSED))!);
    return { kind: 'close', reason: 'refused' };
  }

  /** Admit one call in arrival order, then run its work outside that order. */
  private serve(id: string, call: RelayCall): void {
    const server = this.options.calls;
    if (!server) return;
    const { computerId } = this.end;
    const failed = (error?: unknown) =>
      this.send(
        encodeRelayFrame(
          relayCallRefusalFrame(id, saysAskAgainSoon(error) ? CALL_ASK_SOON : CALL_FAILED)
        )!
      );
    const admitted = this.home.calls.admit(computerId, async () => {
      // A repeat of a running tool call from the same boot joins it: no place, no second run (W12).
      const running =
        call.op === 'tools.call' ? this.home.calls.joining(computerId, this.bootId, id) : undefined;
      if (running) return void running.then((body) => this.answer(id, call, body), failed);
      const capped = isCappedCall(call.op);
      if (capped && this.home.calls.full(computerId)) return this.refuseLater(id, TOO_MANY_CALLS);
      const refused = await server.admit?.(call);
      if (refused) {
        this.send(encodeRelayFrame(relayCallRefusalFrame(id, refused))!);
        return;
      }
      const place = this.home.calls.start(computerId, id, this.caller(), call.op);
      if (!place) return this.refuseLater(id, ALREADY_RUNNING);
      // A server that throws at once fails the one call, like one that rejects.
      const work = Promise.resolve().then(() =>
        server.serve(call, place.signal, {
          hostId: this.options.computer?.hostId,
          bootId: this.bootId,
          callId: id,
          agreed: this.agreed,
          hold: place.hold,
        })
      );
      place.answering(work);
      void work.then((body) => this.answer(id, call, body), failed).finally(place.finish);
    });
    // A policy check that throws fails the one call, uncounted.
    admitted.catch(failed);
  }

  private answer(id: string, call: RelayCall, body: unknown): AgentComputerRead {
    this.send(encodeRelayCallResultFrame(id, call.op, body));
    return { kind: 'answered' };
  }

  /** A protocol refusal, answered now: counted, and the connection closes past the limit. */
  private refuse(id: string, error: RelayError): AgentComputerRead {
    if (this.home.calls.refused(this.end.computerId)) return { kind: 'close', reason: 'refusals' };
    // A refusal is a few hundred bytes, so it always encodes.
    return this.send(encodeRelayFrame(relayCallRefusalFrame(id, error))!)
      ? { kind: 'answered' }
      : { kind: 'close' };
  }

  /** A protocol refusal with nothing to answer: counted only. */
  private counted(): AgentComputerRead {
    return this.home.calls.refused(this.end.computerId)
      ? { kind: 'close', reason: 'refusals' }
      : { kind: 'answered' };
  }

  /** A protocol refusal from inside an admit step, where nothing returns to the connection. */
  private refuseLater(id: string, error: RelayError): void {
    if (this.refuse(id, error).kind !== 'close') return;
    logger.warn('[HubRelay] A computer sent too many refused calls; closing');
    this.end.close(1008);
  }
}
