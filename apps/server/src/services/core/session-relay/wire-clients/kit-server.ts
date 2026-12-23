/**
 * The computer's half of `kit.call` (spec `space-computer-contract` §5.4,
 * step W13): the home's gate allowed a kit tool, and it runs here.
 *
 * Every call is kept by its `callId`, a ULID the home keeps when it sends a
 * call again after a drop, so a kit tool never runs twice for one call (D10):
 *
 * - a repeat while the original still runs joins it, and is answered with the
 *   same outcome on the connection it came on;
 * - a repeat after it finished gets the stored outcome, kept
 *   {@link KIT_OUTCOME_KEEP_MS} after it finished;
 * - `cancel { id }` from the home aborts the run's signal. Nothing is undone,
 *   and the answer is still sent.
 *
 * Every answer is checked against the one output bound and one frame before
 * it is kept (O6): one that does not fit is answered `kit_answer_too_large`,
 * never cut and never left unanswered, since the home's call has no timeout.
 *
 * The ledger is this process's memory, so it outlives a connection but not a
 * restart. A repeat sent to a computer that has since restarted is the home's
 * to answer (`kit-resend.ts` on the home): it gets `call_interrupted` and never
 * runs again.
 *
 * @module services/core/session-relay/wire-clients/kit-server
 */
import type { RelayComputerFrame } from '@dorkos/shared/session-relay';
import {
  KIT_ANSWER_TOO_LARGE,
  KitCallAnswerSchema,
  type KitCallAnswer,
  type KitCallRequest,
  type KitCallRequestFrame,
} from '@dorkos/shared/wire/kit';

/** How long a finished call's outcome is kept for a repeat. */
export const KIT_OUTCOME_KEEP_MS = 10 * 60_000;

/**
 * Runs one kit tool on this computer. A stand-in for step 6's C15 `KitRunner`
 * (`packages/shared/src/computer-kit.ts`), which replaces it.
 */
export interface KitCallRunner {
  /**
   * Run the call's tool with its input, as its agent, in its chat.
   *
   * @param call - The call, as the home's gate allowed it.
   * @param signal - Aborted when the home gives the call up.
   */
  run(call: KitCallRequest, signal: AbortSignal): Promise<KitCallAnswer>;
}

/** What {@link KitServer} may be given beyond its runner. */
export interface KitServerOptions {
  /** The clock, in milliseconds; injectable for tests. */
  now?: () => number;
  /** How long an outcome is kept; {@link KIT_OUTCOME_KEEP_MS} by default. */
  keepMs?: number;
}

/** One connection's view of the kit server: the frames that came on it. */
export interface KitConnection {
  /** Serve one `kit.call` frame, answering on this connection. */
  handle(frame: KitCallRequestFrame): void;
  /** The home gave up the request with this id on this connection. */
  cancel(id: string): void;
}

interface KitEntry {
  readonly outcome: Promise<KitCallAnswer>;
  readonly abort: AbortController;
  /** When the outcome stops being kept; unset while the call runs. */
  keptUntil?: number;
}

/** The kit tool failed in a way that left no answer of its own. */
const KIT_FAILED: KitCallAnswer = {
  ok: false,
  code: 'kit_failed',
  message: 'That tool failed on this computer.',
};

/** Serves the home's kit calls on this computer, one run per `callId`. */
export class KitServer {
  private readonly ledger = new Map<string, KitEntry>();

  /**
   * Start with an empty ledger: this process has run no kit call yet.
   *
   * @param runner - Runs each kit tool.
   * @param options - See {@link KitServerOptions}.
   */
  constructor(
    private readonly runner: KitCallRunner,
    private readonly options: KitServerOptions = {}
  ) {}

  /** The features this computer names in its `hello` for its kit. */
  features(): readonly string[] {
    return ['kit.call'];
  }

  /**
   * Open one connection's view. Request ids start over on each connection, so
   * a `cancel` is read against the requests of the connection it came on.
   *
   * @param reply - Seal and send one frame on that connection.
   */
  connect(reply: (frame: RelayComputerFrame) => void): KitConnection {
    const callIds = new Map<string, string>();
    return {
      handle: (frame) => {
        callIds.set(frame.id, frame.request.callId);
        void this.outcomeOf(frame.request).then((body) => {
          callIds.delete(frame.id);
          reply({ type: 'result', id: frame.id, ok: true, body });
        });
      },
      cancel: (id) => {
        const callId = callIds.get(id);
        if (callId !== undefined) this.ledger.get(callId)?.abort.abort();
      },
    };
  }

  /**
   * The call's outcome: a run already under way or kept, or a new run.
   * Never rejects.
   *
   * @param call - The call.
   */
  outcomeOf(call: KitCallRequest): Promise<KitCallAnswer> {
    this.forgetExpired();
    const known = this.ledger.get(call.callId);
    if (known) return known.outcome;
    const abort = new AbortController();
    const outcome = this.runner.run(call, abort.signal).then(
      (answer) => KitCallAnswerSchema.safeParse(answer).data ?? KIT_ANSWER_TOO_LARGE,
      () => KIT_FAILED
    );
    const entry: KitEntry = { outcome, abort };
    this.ledger.set(call.callId, entry);
    void outcome.then(() => {
      entry.keptUntil = this.now() + (this.options.keepMs ?? KIT_OUTCOME_KEEP_MS);
    });
    return outcome;
  }

  private forgetExpired(): void {
    const now = this.now();
    for (const [callId, entry] of this.ledger) {
      if (entry.keptUntil !== undefined && entry.keptUntil <= now) this.ledger.delete(callId);
    }
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }
}
