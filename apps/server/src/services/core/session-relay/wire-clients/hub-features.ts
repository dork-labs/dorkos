/**
 * The computer's half of the agent-computer channel (spec
 * `space-computer-contract` §4.1, steps W1 and W7): what the home agreed to,
 * the calls this computer makes on that agreement, and its status.
 *
 * A computer whose pin says `computer`, or that named no agent-computer feature
 * in its `hello`, reads its home's frames exactly as before, with the strict
 * `RelayWebFrameSchema`, so a `features` frame or an agent-computer request
 * closes its connection. The role is the pin's, from the home's signed link
 * answer (step W2): a home cannot make a linked Mac an agent computer later.
 *
 * An agent computer that named one reads with `HomeToAgentComputerFrameSchema` and:
 *
 * - accepts the home's `features` frame only as the first sealed frame after
 *   its `finish`, and only once; a second one, or one after any other frame,
 *   closes the connection. A replayed frame never opens (the channel's
 *   sequence), so it closes too;
 * - agrees to the intersection of both signed lists, and nothing until the
 *   frame arrives, so an older home that sends none is asked nothing;
 * - refuses a call outside that set before it is sent, naming the feature;
 * - answers a home request it does not serve with `needs_update`, naming the
 *   feature, and keeps the connection.
 *
 * With `computer.status.runs` agreed and a report source given, it sends its
 * status first (`status-reporter.ts`) and makes no other call until the home
 * has answered one; a refused status (another copy of this computer is
 * connected) marks the connection `duplicate`. Calls (`tools.call`) wait in
 * order for one of the cap's places (`call-lanes.ts`) and have no timeout of
 * their own: the home answers each, or the connection ends. Every call id is a
 * ULID, increasing, so the home can tell a repeated status from a new one.
 *
 * An agent computer's turns start, stop and are answered only through the turn
 * port, so its pin refuses `session.send`, `session.interrupt` and
 * `interaction.respond` (invariant N1).
 *
 * The reads (step W8) go to the computer's read server, each only once both
 * sides named it. With `session.snapshot` agreed, a `session.stream` that names
 * its runtime (a forwarding runtime's) goes there too and carries the raw
 * stream; one without (the hub's chat view) keeps the computer's own durable
 * stream: a computer names the reads only while it
 * serves that stream, so the two always come together.
 *
 * An agent's facts (`agents.sync`, step W11) go to the computer's copies
 * (`agent-sync/agent-sync-server.ts`): a remove once `agents.sync` is agreed, a put only
 * with `agents.sync.facts` agreed too. A put without facts is never served.
 * Each one is handed over with whether `agents.sync.launch` was agreed, so a
 * put's answer carries the launch facts only then (W11 PR2). The rules copy
 * (`rules.put`, `rules.drop`, W10) goes to the computer's copies once
 * `rules.copy` is agreed, and a status answer's renewals to the same place
 * (`hub-served.ts` routes both).
 *
 * A `kit.call` (W13) goes to the computer's kit server (`kit-server.ts`) once
 * both named it, and a `cancel` gives one up.
 *
 * With `runner.lease` agreed (W18), each status names the runner leases this
 * computer holds, and each answer's renewals go to its leases, counted from
 * the moment that very status was sent: this is the only path a lease is
 * granted by. A first grant sends a status at once, so the home hears of it.
 *
 * @module services/core/session-relay/wire-clients/hub-features
 */
import { monotonicFactory } from 'ulidx';
import {
  AGENT_COMPUTER_RELAY_FEATURES,
  encodeRelayCallFrame,
  missingRelayCallFeature,
  parseRelayCallResult,
  type RelayCall,
  type RelayCallResultFrame,
} from '@dorkos/shared/session-relay-agent-computer';
import {
  RelayWebFrameSchema,
  decodeRelayFrame,
  encodeRelayFrame,
  type RelayComputerFrame,
  type RelayError,
  type RelayWebFrame,
} from '@dorkos/shared/session-relay';
import {
  agreedAgentComputerFeatures,
  isAgentComputerFeature,
  namesAgentComputerFeature,
  wireFeatureRefusal,
  type AgentComputerFeature,
} from '@dorkos/shared/wire/features';
import type { ComputerRole } from '@dorkos/shared/wire/link';
import { COMPUTER_STATUS_REFUSED, type ComputerStatusCall } from '@dorkos/shared/wire/status';
import { HomeToAgentComputerFrameSchema, READ_FEATURES, isReadOp } from '@dorkos/shared/wire/reads';
import type { SignedRulesCopy } from '@dorkos/shared/wire/rules';
import type { AgentComputerReadFrame } from '../agent-computer-server.js';
import { AGENT_COMPUTER_CAPPED_CALLS } from '@dorkos/shared/wire/limits';
import { CallLanes } from './call-lanes.js';
import { StatusReporter, type ComputerReportSource } from './status-reporter.js';
import type { OutboxSender } from './outbox/outbox-sender.js';
import { servedRequest, statusLeases, statusRenewals, type ServedRequest } from './hub-served.js';
import type { RunnerLeases } from '../runner-lease/runner-leases.js';
import type { KitConnection, KitServer } from './kit-server.js';
import type { KitCallRequestFrame } from '@dorkos/shared/wire/kit';

/** How long one call that the home answers at once waits for its `call.result`. */
const RELAY_CALL_TIMEOUT_MS = 30_000;

/** The connection ended, or never opened, before the call was answered. */
export const RELAY_HUB_OFFLINE: RelayError = {
  status: 503,
  code: 'internal',
  message: 'This computer’s DorkOS in the cloud is not connected right now.',
};

/** The home did not answer a call in time. */
const CALL_TIMED_OUT: RelayError = {
  status: 504,
  code: 'internal',
  message: 'This computer’s DorkOS in the cloud did not answer in time.',
};

/** The home's answer did not match the call. */
const CALL_BAD_ANSWER: RelayError = {
  status: 502,
  code: 'internal',
  message: 'This computer’s DorkOS in the cloud sent an answer that could not be read.',
};

/** A chat operation an agent computer never serves: its turns go through the turn port. */
const TURN_PORT_ONLY: RelayError = {
  status: 403,
  code: 'not_supported',
  message: 'This computer’s turns start, stop and are answered only by its home.',
};

/** The chat operations that would start, steer or answer a turn outside the turn port. */
const TURN_STEERING_OPS: ReadonlySet<string> = new Set([
  'session.send',
  'session.interrupt',
  'interaction.respond',
]);

/**
 * Every call id this process makes, increasing even when the wall clock steps
 * back, so the home can tell a repeated status from a new one across redials.
 */
const mintCallId = monotonicFactory();

/**
 * What a computer reports itself with: named in its `hello` beside what its
 * server serves, only by an agent-computer pin with something to report. A
 * `computer` pin's hello is today's.
 */
const COMPUTER_REPORT_FEATURES = [
  'computer.status',
  'computer.status.runs',
  'computer.status.refusals',
  'call.cancel',
] as const satisfies readonly AgentComputerFeature[];

/**
 * The features a computer names in its `hello`: everything its server serves,
 * and, on an agent-computer pin with a report source, the features it reports
 * itself with.
 *
 * @param served - What its server serves.
 * @param role - What its pin says it was linked as.
 * @param report - What it reports: read now; none, or one that gives none, reports nothing.
 * @param reads - The reads its read server serves (W8).
 * @param agents - What its copies of its agents serve (W11).
 * @param rules - What its rules copies serve: `rules.copy` (W10).
 * @param kit - What its kit server serves (W13).
 */
export function helloFeatures(
  served: readonly string[],
  role: ComputerRole,
  report: (() => ComputerReportSource | null) | undefined,
  reads: readonly string[] = [],
  agents: readonly string[] = [],
  rules: readonly string[] = [],
  kit: readonly string[] = []
): string[] {
  if (role !== 'agent-computer') return [...served];
  const reports = (report?.() ?? null) !== null ? COMPUTER_REPORT_FEATURES : [];
  return [...new Set([...served, ...reports, ...reads, ...agents, ...rules, ...kit])];
}

/** A call's outcome: the checked answer body, or why there is none. */
export type RelayCallOutcome = { ok: true; body: unknown } | { ok: false; error: RelayError };

/** What one opened inner frame from the home comes to. */
export type HubFrameRead =
  /** A frame for the chat operations: handle it as before. */
  | { kind: 'web'; frame: RelayWebFrame }
  /** Answer the home with this frame. */
  | { kind: 'reply'; frame: RelayComputerFrame }
  /** A read, or a raw stream, for the computer's read server. */
  | { kind: 'read'; frame: AgentComputerReadFrame }
  /** A request served from the computer's own stores (`hub-served.ts`). */
  | ServedRequest
  /** Taken care of here. */
  | { kind: 'handled' }
  /** Close the connection. */
  | { kind: 'close' };

/** What a link may be given beyond its hello and role. */
export interface HubFeatureLinkOptions {
  /** Seal and send one inner frame's text; `false` when it could not go out. */
  send?: (text: string) => boolean;
  /** What this computer reports; no status is sent without it. */
  report?: ComputerReportSource | null;
  /** Told each time the home answers a status: this copy is the live one. */
  onAccepted?: () => void;
  /** How long a call the home answers at once waits; injectable for tests. */
  callTimeoutMs?: number;
  /** This computer's outbox sender: sends once the home answered the first status (W14). */
  outbox?: Pick<OutboxSender, 'attach' | 'detach'> | null;
  /** Told the renewals each status answer carries under `rules.copy` (W10). */
  onRenewals?: (renewals: readonly SignedRulesCopy[]) => void;
  /** This computer's kit server (W13); a `kit.call` is refused without one. */
  kit?: Pick<KitServer, 'connect'> | null;
  /** This computer's runner leases (W18): named in each status, renewed by each answer. */
  leases?: Pick<RunnerLeases, 'apply' | 'now' | 'held'> | null;
}

interface PendingCall {
  op: RelayCall['op'];
  /** For a status: when it was sent, on the leases' clock (W18). */
  sentAt?: number;
  resolve: (outcome: RelayCallOutcome) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

/** One connection's agreement with its home, and the calls made on it. */
export class HubFeatureLink {
  private agreedSet: readonly AgentComputerFeature[] = [];
  private heard = false;
  private readonly pending = new Map<string, PendingCall>();
  private readonly lanes = new CallLanes();
  private reporter: StatusReporter | null = null;
  /** Opens once the home answered this connection's first status; `null` while open. */
  private ready: Promise<void> | null = null;
  private readyNow: (() => void) | null = null;
  private refusedAsCopy = false;
  private readonly kit: KitConnection | null;
  /** Whether this computer's pin says `agent-computer` and its `hello` named such a feature. */
  readonly speaks: boolean;

  /**
   * Start a connection's agreement: nothing is agreed until the home's frame.
   *
   * @param named - The features this computer named in its `hello`.
   * @param role - What this computer's pin says it was linked as.
   * @param options - See {@link HubFeatureLinkOptions}.
   */
  constructor(
    private readonly named: readonly string[],
    private readonly role: ComputerRole,
    private readonly options: HubFeatureLinkOptions = {}
  ) {
    this.speaks = role === 'agent-computer' && namesAgentComputerFeature(named);
    const send = options.send ?? (() => false);
    this.kit = options.kit?.connect((frame) => void send(encodeRelayFrame(frame) ?? '')) ?? null;
  }

  /** The agent-computer features both sides named; empty until the home's frame arrives. */
  get agreed(): readonly AgentComputerFeature[] {
    return this.agreedSet;
  }

  /** Whether the home refused this connection's status: another copy of this computer is live. */
  get duplicate(): boolean {
    return this.refusedAsCopy;
  }

  /**
   * Read one opened inner frame from the home.
   *
   * @param inner - The opened inner frame's text.
   */
  read(inner: string): HubFrameRead {
    const first = !this.heard;
    this.heard = true;
    const schema = this.speaks ? HomeToAgentComputerFrameSchema : RelayWebFrameSchema;
    const frame = decodeRelayFrame(inner, schema);
    if (!frame) return { kind: 'close' };
    if (frame.type === 'request' && this.role === 'agent-computer') {
      if (TURN_STEERING_OPS.has(frame.request.op)) return this.replyError(frame.id, TURN_PORT_ONLY);
    }
    // A home that sends no features frame, or agrees no reporting, never takes
    // a status: this proved connection is all the acceptance there will be.
    if (first && (!this.speaks || frame.type !== 'features')) this.options.onAccepted?.();
    if (!this.speaks) return { kind: 'web', frame: frame as RelayWebFrame };
    switch (frame.type) {
      case 'features':
        if (!first) return { kind: 'close' };
        this.agreedSet = agreedAgentComputerFeatures(this.named, frame.features);
        if (!this.startReporting()) this.options.onAccepted?.();
        return { kind: 'handled' };
      case 'call.result':
        this.settle(frame);
        return { kind: 'handled' };
      case 'cancel':
        // A read is given up by `stream.close`; a `kit.call` by `cancel`.
        if (!this.agreedSet.includes('call.cancel')) return { kind: 'close' };
        this.kit?.cancel(frame.id);
        return { kind: 'handled' };
      case 'request': {
        const op = frame.request.op;
        if (isReadOp(op)) {
          return this.agreedSet.includes(READ_FEATURES[op])
            ? { kind: 'read', frame: frame as AgentComputerReadFrame }
            : this.replyError(frame.id, wireFeatureRefusal(READ_FEATURES[op]));
        }
        // Only a forwarding runtime's stream names its runtime: that one is raw.
        // The hub's chat view opens one without, which keeps the computer's own
        // durable stream, snapshot first, exactly as before.
        if (op === 'session.stream' && 'runtime' in frame.request) {
          return this.agreedSet.includes('session.snapshot')
            ? { kind: 'read', frame: frame as AgentComputerReadFrame }
            : this.replyError(frame.id, wireFeatureRefusal('session.snapshot'));
        }
        const served = servedRequest(this.agreedSet, frame);
        if (served?.kind === 'refuse') return this.replyError(served.id, served.error);
        if (served) return served;
        if (op === 'kit.call') {
          if (!this.kit || !this.agreedSet.includes('kit.call')) {
            return this.replyError(frame.id, wireFeatureRefusal('kit.call'));
          }
          this.kit.handle(frame as KitCallRequestFrame);
          return { kind: 'handled' };
        }
        if (!(AGENT_COMPUTER_RELAY_FEATURES as readonly string[]).includes(op)) {
          return { kind: 'web', frame: frame as RelayWebFrame };
        }
        // No other agent-computer request is served yet, agreed or not.
        return this.replyError(frame.id, wireFeatureRefusal(op as AgentComputerFeature));
      }
      default:
        return { kind: 'web', frame };
    }
  }

  /**
   * Make one call to the home, or refuse it here when the home did not agree
   * to its feature. A `tools.call` waits in order for a place under the cap.
   * Never rejects.
   *
   * @param call - The call.
   * @param send - Seal and send the call's text; the link's own by default.
   * @param signal - Give the call up: the home is told by `cancel` when it agreed `call.cancel`.
   */
  async call(
    call: RelayCall,
    send: (text: string) => boolean = this.options.send ?? (() => false),
    signal?: AbortSignal
  ): Promise<RelayCallOutcome> {
    const feature = missingRelayCallFeature(this.agreedSet, call);
    if (feature !== null) return { ok: false, error: wireFeatureRefusal(feature) };
    // Nothing is awaited on the way when nothing waits, so a free call goes out at once.
    if (call.op !== 'computer.status' && this.ready) await this.ready;
    const capped = AGENT_COMPUTER_CAPPED_CALLS.includes(call.op);
    if (capped && !this.lanes.take() && !(await this.lanes.acquire())) {
      return { ok: false, error: RELAY_HUB_OFFLINE };
    }
    const id = mintCallId();
    const outcome = await this.sendCall(id, call, send, capped, signal);
    if (capped) this.lanes.release();
    return outcome;
  }

  /** The connection ended: every call still waiting fails, and reporting stops. */
  closeAll(): void {
    this.reporter?.stop();
    this.options.outbox?.detach();
    this.lanes.closeAll();
    this.readyNow?.();
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const call of waiting) {
      if (call.timer) clearTimeout(call.timer);
      call.resolve({ ok: false, error: RELAY_HUB_OFFLINE });
    }
  }

  private sendCall(
    id: string,
    call: RelayCall,
    send: (text: string) => boolean,
    capped: boolean,
    signal?: AbortSignal
  ): Promise<RelayCallOutcome> {
    const encoded = encodeRelayCallFrame(id, call);
    if (!encoded.ok) return Promise.resolve({ ok: false, error: encoded.error });
    if (!send(encoded.text)) return Promise.resolve({ ok: false, error: RELAY_HUB_OFFLINE });
    return new Promise((settled) => {
      // The abort listener goes with the call, however it ends.
      const done = new AbortController();
      const resolve = (outcome: RelayCallOutcome) => {
        done.abort();
        settled(outcome);
      };
      // A capped call is the home's to finish: it waits for the answer or the end.
      const timer = capped
        ? null
        : setTimeout(() => {
            if (this.pending.delete(id)) resolve({ ok: false, error: CALL_TIMED_OUT });
          }, this.options.callTimeoutMs ?? RELAY_CALL_TIMEOUT_MS);
      (timer as { unref?: () => void } | null)?.unref?.();
      // A lease renewed by this status's answer counts from now: its send (W18).
      const sentAt = call.op === 'computer.status' ? this.options.leases?.now() : undefined;
      this.pending.set(id, {
        op: call.op,
        resolve,
        timer,
        ...(sentAt === undefined ? {} : { sentAt }),
      });
      signal?.addEventListener('abort', () => this.giveUp(id, send), {
        once: true,
        signal: done.signal,
      });
    });
  }

  /** Tell the home a call was given up, when it agreed to hear it. */
  private giveUp(id: string, send: (text: string) => boolean): void {
    if (!this.pending.has(id) || !this.agreedSet.includes('call.cancel')) return;
    send(encodeRelayFrame({ type: 'cancel', id })!);
  }

  /**
   * Start sending statuses, when both sides agreed to them and there is
   * something to report.
   *
   * @returns Whether it started.
   */
  private startReporting(): boolean {
    const source = this.options.report;
    if (!source || !this.agreedSet.includes('computer.status.runs')) return false;
    this.ready = new Promise((resolve) => {
      this.readyNow = () => {
        this.ready = null;
        resolve();
      };
    });
    const leases = this.agreedSet.includes('runner.lease') ? this.options.leases : null;
    this.reporter = new StatusReporter(
      source,
      (status) => this.sendStatus(status),
      this.agreedSet.includes('computer.status.refusals'),
      leases ? () => leases.held() : undefined
    );
    this.reporter.start();
    return true;
  }

  private async sendStatus(status: ComputerStatusCall): Promise<boolean> {
    const outcome = await this.call(status);
    if (outcome.ok) {
      const first = this.ready !== null;
      this.readyNow?.();
      this.options.onAccepted?.();
      // The status goes first after a connection, then the outbox drains (spec §7.4).
      if (first) this.options.outbox?.attach((report) => this.call(report));
    }
    return outcome.ok;
  }

  /** The answer's runner leases, from the moment its status was sent; a first one reports at once. */
  private takeLeases(body: unknown, sentAt: number | undefined): void {
    const leases = this.options.leases;
    if (!leases || sentAt === undefined || !this.agreedSet.includes('runner.lease')) return;
    const grants = statusLeases(body);
    if (grants.length > 0 && leases.apply(grants, sentAt)) this.reporter?.report();
  }

  private replyError(id: string, error: RelayError): HubFrameRead {
    return { kind: 'reply', frame: { type: 'error', id, ok: false, error } };
  }

  private settle(frame: RelayCallResultFrame): void {
    const call = this.pending.get(frame.id);
    if (!call) return;
    this.pending.delete(frame.id);
    if (call.timer) clearTimeout(call.timer);
    if (!frame.ok) {
      // Marked now, before the home's close that follows it is read.
      if (call.op === 'computer.status' && frame.error.status === COMPUTER_STATUS_REFUSED.status) {
        this.refusedAsCopy = true;
      }
      // A feature the home names is believed only when this build knows it.
      const { feature, ...error } = frame.error;
      const known = feature !== undefined && isAgentComputerFeature(feature);
      call.resolve({ ok: false, error: known ? { ...error, feature } : error });
      return;
    }
    let body = parseRelayCallResult(call.op, frame.body);
    // Every status answer says how many earlier calls the home still runs,
    // and may carry renewals, under `rules.copy` only.
    if (body !== null && call.op === 'computer.status') {
      const renewals = statusRenewals(body, this.agreedSet);
      if (renewals === null) body = null;
      else {
        this.lanes.setEarlier((body as { earlierCalls?: number }).earlierCalls ?? 0);
        if (renewals.length > 0) this.options.onRenewals?.(renewals);
        this.takeLeases(body, call.sentAt);
      }
    }
    call.resolve(body === null ? { ok: false, error: CALL_BAD_ANSWER } : { ok: true, body });
  }
}
