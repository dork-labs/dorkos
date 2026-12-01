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
 *   or not. On a connection that agreed `computer.status.runs`, nothing else
 *   is served until a status has made the connection live.
 * - **A call** is admitted in the order it arrived, per computer
 *   (`computer-status/computer-calls.ts`): the agreed set, the per-computer cap
 *   of `AGENT_COMPUTER_MAX_INFLIGHT_CALLS`, then the server's own policy. Its
 *   work runs outside that order.
 * - **A `cancel`** aborts the named call's signal; the call is still answered.
 *
 * A call outside the agreed set, one it cannot read, or one past the cap is a
 * protocol refusal: answered with a refusing `call.result` while the
 * connection stays up, and counted per computer; past `HOME_MAX_REFUSALS` in
 * `HOME_REFUSAL_WINDOW_MS` the connection closes. A refusal by the server's
 * policy is answered the same way and never counted. Any other frame it
 * cannot read closes the connection, as today.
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
import { COMPUTER_STATUS_REFUSED } from '@dorkos/shared/wire/status';
import type { ComputerRole } from '@dorkos/shared/wire/link';
import { logger } from '../../../lib/logger.js';
import type { ChannelEnd } from './hub-relay-registry.js';
import {
  homeComputers,
  type ComputerHello,
  type HomeComputers,
} from './computer-status/home-computers.js';

export { HOME_MAX_REFUSALS, HOME_REFUSAL_WINDOW_MS } from './computer-status/computer-calls.js';

/** A call past `AGENT_COMPUTER_MAX_INFLIGHT_CALLS` for this computer, on any of its connections. */
const TOO_MANY_CALLS: RelayError = {
  status: 429,
  code: 'rate_limited',
  message: 'Too many calls at once. Wait for one to finish.',
};

/** A call before the connection's first status made it live. */
const STATUS_FIRST: RelayError = {
  status: 425,
  code: 'too_early',
  message: 'Report this computer’s status first.',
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
  /** Answer one call. The body is checked before it is sent. `signal` aborts on `cancel`. */
  serve(call: RelayCall, signal: AbortSignal): Promise<unknown>;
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
  /** The boot the connection's first status named; `null` before one. */
  bootId: string | null = null;
  /** When the computer was last heard on this connection, on the home's steady clock. */
  heardAt: number;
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
    this.home = options.home ?? homeComputers;
    this.heardAt = this.home.clock.steady();
    this.home.registry.noteLink(end, this);
  }

  /**
   * Read one opened inner frame. A frame the chat operations use comes back
   * for the connection to handle; a status, a call or a `cancel` is taken here.
   *
   * @param inner - The opened inner frame's text.
   */
  read(inner: string): AgentComputerRead {
    this.heardAt = this.home.clock.steady();
    const frame = decodeRelayFrame(inner, AgentComputerFrameSchema);
    if (frame === null) {
      // Only a call is answered rather than closed on, and its refusal names
      // nothing from it but the id it is answering.
      const id = readRelayCallId(inner);
      return id === null ? { kind: 'close' } : this.refuse(id, wireFeatureRefusal());
    }
    if (frame.type === 'cancel') {
      if (!this.agreed.includes('call.cancel')) return this.counted();
      this.home.calls.cancel(this.end.computerId, frame.id);
      return { kind: 'answered' };
    }
    if (frame.type !== 'call') return { kind: 'frame', frame };
    const missing = missingRelayCallFeature(this.agreed, frame.call);
    if (missing !== null) return this.refuse(frame.id, wireFeatureRefusal(missing));
    if (frame.call.op === 'computer.status') return this.status(frame.id, frame.call);
    if (this.reportsRuns && !this.home.registry.isLive(this.end)) {
      return this.refuse(frame.id, STATUS_FIRST);
    }
    this.serve(frame.id, frame.call);
    return { kind: 'answered' };
  }

  /** Take a status at once: answered, refused as a protocol refusal, or refused and closed. */
  private status(
    id: string,
    call: Extract<RelayCall, { op: 'computer.status' }>
  ): AgentComputerRead {
    const outcome = this.home.takeStatus(this.end, this, id, call);
    if (outcome.kind === 'protocol') return this.refuse(id, outcome.error);
    if (outcome.kind === 'refused') {
      this.send(encodeRelayFrame(relayCallRefusalFrame(id, COMPUTER_STATUS_REFUSED))!);
      return { kind: 'close', reason: 'refused' };
    }
    return this.answer(id, call, outcome.body);
  }

  /** Admit one call in arrival order, then run its work outside that order. */
  private serve(id: string, call: RelayCall): void {
    const server = this.options.calls;
    if (!server) return;
    const { computerId } = this.end;
    void this.home.calls.admit(computerId, async () => {
      if (this.home.calls.full(computerId)) return this.refuseLater(id, TOO_MANY_CALLS);
      const refused = await server.admit?.(call);
      if (refused) {
        this.send(encodeRelayFrame(relayCallRefusalFrame(id, refused))!);
        return;
      }
      const signal = this.home.calls.start(computerId, id, this.end);
      if (!signal) return this.refuseLater(id, ALREADY_RUNNING);
      // A server that throws at once fails the one call, like one that rejects.
      void Promise.resolve()
        .then(() => server.serve(call, signal))
        .then(
          (body) => this.answer(id, call, body),
          () => this.send(encodeRelayFrame(relayCallRefusalFrame(id, CALL_FAILED))!)
        )
        .finally(() => this.home.calls.finish(computerId, id));
    });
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
