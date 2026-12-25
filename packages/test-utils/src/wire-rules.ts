/**
 * The rules copy in the wire suite (spec `space-computer-contract` §5.6, step
 * W10), and the turn start it comes before (§5.2, step W15): the home's rules
 * copies and the computer's, as the server builds them, and the pieces both
 * runners share to join them: the home's control lane in process, and the
 * view a case drives and reads.
 *
 * @module test-utils/wire-rules
 */
import type { RelayComputerFrame, RelayError } from '@dorkos/shared/session-relay';
import type { AgentComputerFeature } from '@dorkos/shared/wire/features';
import type { PauseConfigFrame } from '@dorkos/shared/wire/pause-config';
import type { RulesRequestFrame, SignedRulesCopy } from '@dorkos/shared/wire/rules';
import type { TurnControlRequest, TurnRequestFrame, TurnStartRun } from '@dorkos/shared/wire/turns';

/** A control request's outcome over the channel. */
export type WireControlAnswer = { ok: true; body: unknown } | { ok: false; error: RelayError };

/** The home's connection as its rules copies go out on it: the real connection's control lane. */
export interface WireRulesChannel {
  readonly computerId: string;
  sendControl(
    features: readonly AgentComputerFeature[],
    encode: (id: string) => string | null,
    parse: (body: unknown) => unknown
  ): Promise<WireControlAnswer>;
}

/** How one put, drop or forged send came out. */
export type WireRulesResult =
  { ok: true; version?: number } | { ok: false; reason: string } | { ok: false; error: RelayError };

/** A `turn.start` the home sent (W15): the start itself, and the computer's answer. */
interface WireTurnStart {
  readonly sent: TurnStartRun;
  readonly answer: WireControlAnswer;
}

/** A put through the home's own signer. */
export interface WireRulesPut {
  /** The copy's life; 5 minutes when not given. */
  lifeMs?: number;
  /** Rules too large for the cap. */
  oversize?: boolean;
}

/** A copy a case makes past the home's signer and its frame check. */
export interface WireRulesForge {
  readonly runId: string;
  readonly version: number;
  /** Its life; 60 seconds when not given. */
  readonly lifeMs?: number;
  /** Signed with a key the computer never pinned. */
  readonly stranger?: boolean;
  /** The computer it names; the case's computer when not given. */
  readonly computerId?: string;
  /** A body over the cap. */
  readonly oversize?: boolean;
}

/** The home's rules copies, as the server builds them over a case's home. */
export interface WireRulesHome {
  /** Sign a run's copy with the home's real signer and send it. */
  put(channel: WireRulesChannel, runId: string, options?: WireRulesPut): Promise<WireRulesResult>;
  /** End a run's copy. */
  drop(channel: WireRulesChannel, runId: string): Promise<WireRulesResult>;
  /** Send a forged copy as is. */
  send(channel: WireRulesChannel, forge: WireRulesForge): Promise<WireRulesResult>;
  /** Send a run's whole `turn.start` (W15), as the home builds it. */
  start(channel: WireRulesChannel, runId: string): Promise<WireTurnStart>;
  /** Send a `turn.stop`, `turn.answer` or `sessions.end` (W16), as the home encodes it. */
  control(channel: WireRulesChannel, request: TurnControlRequest): Promise<WireControlAnswer>;
}

/**
 * A computer process's rules copies, as the server builds them on a case's
 * clock, and the turn starts it takes after them (W15).
 */
export interface WireRulesComputer {
  features(): readonly string[];
  handle(
    frame: RulesRequestFrame | TurnRequestFrame | PauseConfigFrame,
    emit: (frame: RelayComputerFrame) => void
  ): void;
  /** Every start it accepted, as it got them. */
  started(): readonly TurnStartRun[];
  renew(renewals: readonly SignedRulesCopy[]): void;
  /** The run was told to start. */
  bind(runId: string): void;
  /** Whether it holds a copy for the run with life left now. */
  hasValidCopy(runId: string): boolean;
}

/** The rules copy, as a case drives and reads it. */
export interface WireRulesView {
  /** The home signs and sends a run's copy on the live connection. */
  put(runId: string, options?: WireRulesPut): Promise<WireRulesResult>;
  /** The home ends a run's copy. */
  drop(runId: string): Promise<WireRulesResult>;
  /** A forged copy goes out on the live connection. */
  send(forge: WireRulesForge): Promise<WireRulesResult>;
  /** Whether the current computer process holds a valid copy for the run. */
  holds(runId: string): boolean;
  /** The computer is told the run started. */
  bind(runId: string): void;
  /** The home sends a run's whole `turn.start` on the live connection (W15). */
  start(runId: string): Promise<WireTurnStart>;
  /** Every start the current computer process accepted, as it got them. */
  started(): readonly TurnStartRun[];
  /** The home sends a `turn.stop`, `turn.answer` or `sessions.end` on the live connection (W16). */
  control(request: TurnControlRequest): Promise<WireControlAnswer>;
}

/** The connection ended before or while a request was open. */
const OFFLINE: RelayError = {
  status: 503,
  code: 'internal',
  message: 'That computer is not connected right now.',
};

/** One in-process connection's control requests on the home's side, as the real connection keeps them. */
export class InProcessControl implements WireRulesChannel {
  readonly computerId: string;
  private next = 0;
  private readonly open = new Map<
    string,
    { parse: (body: unknown) => unknown; resolve: (answer: WireControlAnswer) => void }
  >();

  /**
   * Hold one connection's control requests.
   *
   * @param computerId - The computer on the other end.
   * @param send - Send one frame's text; `false` when the connection is down.
   * @param agreed - What the two agreed.
   */
  constructor(
    computerId: string,
    private readonly send: (text: string) => boolean,
    private readonly agreed: () => readonly string[]
  ) {
    this.computerId = computerId;
  }

  sendControl(
    features: readonly AgentComputerFeature[],
    encode: (id: string) => string | null,
    parse: (body: unknown) => unknown
  ): Promise<WireControlAnswer> {
    const missing = features.find((one) => !this.agreed().includes(one));
    if (missing) {
      return Promise.resolve({
        ok: false,
        error: { status: 501, code: 'needs_update', feature: missing, message: 'Needs an update.' },
      });
    }
    this.next += 1;
    const id = `c${this.next}`;
    const text = encode(id);
    if (text === null || !this.send(text)) return Promise.resolve({ ok: false, error: OFFLINE });
    return new Promise((resolve) => this.open.set(id, { parse, resolve }));
  }

  /**
   * Take one frame the home's link let through.
   *
   * @param frame - The frame.
   */
  deliver(frame: unknown): void {
    const read = frame as { type?: string; id?: string; body?: unknown; error?: RelayError };
    const waiting = read.id === undefined ? undefined : this.open.get(read.id);
    if (!waiting || (read.type !== 'result' && read.type !== 'error')) return;
    this.open.delete(read.id!);
    if (read.type === 'error') return waiting.resolve({ ok: false, error: read.error! });
    const body = waiting.parse(read.body);
    waiting.resolve(
      body === null
        ? { ok: false, error: { status: 502, code: 'internal', message: 'Bad answer.' } }
        : { ok: true, body }
    );
  }

  /** The connection ended: every open request fails. */
  closeAll(): void {
    for (const [id, waiting] of [...this.open]) {
      this.open.delete(id);
      waiting.resolve({ ok: false, error: OFFLINE });
    }
  }
}

/**
 * The rules copy as a case drives it, over the home and whichever connection
 * and computer process are current, or `null` when the case has none.
 *
 * @param home - The home's rules copies.
 * @param channel - The live connection's control lane, or `null` while down.
 * @param computer - The current computer process's copies.
 */
export function rulesView(
  home: WireRulesHome | null,
  channel: () => WireRulesChannel | null,
  computer: () => WireRulesComputer | null
): WireRulesView | null {
  if (!home) return null;
  const live = (): WireRulesChannel =>
    channel() ?? {
      computerId: '',
      sendControl: () => Promise.resolve({ ok: false, error: OFFLINE }),
    };
  const copies = (): WireRulesComputer => {
    const current = computer();
    if (!current) throw new Error('This computer keeps no rules copies');
    return current;
  };
  return {
    put: (runId, options) => home.put(live(), runId, options),
    drop: (runId) => home.drop(live(), runId),
    send: (forge) => home.send(live(), forge),
    holds: (runId) => copies().hasValidCopy(runId),
    bind: (runId) => copies().bind(runId),
    start: (runId) => home.start(live(), runId),
    started: () => copies().started(),
    control: (request) => home.control(live(), request),
  };
}
