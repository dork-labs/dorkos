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
 * - a repeat is the same call only when it names the same agent, chat and
 *   tool; one whose `callId` names another call is refused `invalid_input`
 *   and never handed that call's outcome;
 * - `cancel { id }` from the home aborts the run's signal. Nothing is undone,
 *   and the answer is still sent. A cancelled call that never finishes is
 *   forgotten {@link KIT_OUTCOME_KEEP_MS} after its cancel, so a stuck tool
 *   does not hold memory for the life of the process.
 *
 * This is the wire's edge, so a refusal's text is cut to the wire's 1,000
 * characters here, and only here: a Mac's in-process call hands the payload
 * over whole. Every answer is then checked against the one output bound and
 * one frame before it is kept (O6): one that does not fit is answered
 * `kit_answer_too_large`, never cut and never left unanswered, since the
 * home's call has no timeout; one that fits but is not an answer is
 * `invalid_answer`.
 *
 * The ledger is this process's memory, so it outlives a connection but not a
 * restart. A repeat sent to a computer that has since restarted is the home's
 * to answer (`kit-resend.ts` on the home): it gets `call_interrupted` and never
 * runs again.
 *
 * The tool runs through the computer tools kit's {@link KitRunner} (C15), the
 * same port a Mac's in-process kit call uses, with the same plain context.
 *
 * **The agent's folder is this computer's own (Security S8).** No home path
 * crosses: the call names its agent by id, and the folder the tool is handed
 * is the one this computer chose for that agent when the home placed it here
 * (W11's `agents.sync`). A call for an agent not placed here is refused
 * `agent_not_placed` and runs nothing.
 *
 * @module services/core/session-relay/wire-clients/kit-server
 */
import type { KitCallContext } from '@dorkos/shared/computer-kit';
import type { RelayComputerFrame } from '@dorkos/shared/session-relay';
import { jsonByteLength } from '@dorkos/shared/bounded-json';
import {
  AGENT_COMPUTER_MAX_BODY_BYTES,
  AGENT_COMPUTER_MAX_TOOL_OUTPUT_BYTES,
} from '@dorkos/shared/session-relay-agent-computer';
import {
  KIT_ANSWER_TOO_LARGE,
  KIT_INVALID_ANSWER,
  KitCallAnswerSchema,
  type KitCallAnswer,
  type KitCallRequest,
  type KitCallRequestFrame,
} from '@dorkos/shared/wire/kit';
import type { KitRunner, KitRunnerOutcome } from '../../capability-kit/capability-kit.js';

/** How long a finished call's outcome is kept for a repeat. */
export const KIT_OUTCOME_KEEP_MS = 10 * 60_000;

/**
 * Names the kit tool a call's MCP name stands for (`compact_my_session` to
 * `sessions.compact_my_session`), or `undefined` when it names none here.
 */
export type KitToolIdOf = (toolName: string) => string | undefined;

/** Where this computer keeps one agent placed on it (W11): its folder and its name. */
export interface KitPlacement {
  /** The agent's own folder, under this computer's data folder. */
  readonly homePath: string;
  /** The agent's display name, when its synced copy names one. */
  readonly name?: string;
}

/** This computer's own placement of one agent, or `undefined` when it is not placed here. */
export type KitPlacementOf = (
  agentId: string
) => KitPlacement | undefined | Promise<KitPlacement | undefined>;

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
  /** The call it is: its agent, chat and tool. A repeat must name the same. */
  readonly call: string;
  /** When the entry is forgotten; unset while the call runs and nobody cancelled it. */
  keptUntil?: number;
}

/** The most characters a refusal's text holds on the wire. */
const WIRE_MESSAGE_MAX = 1_000;

/** A `callId` sent again naming another agent, chat or tool: nothing runs. */
const KIT_CALL_ID_REUSED: KitCallAnswer = {
  ok: false,
  code: 'invalid_input',
  message: 'That call id names another call.',
};

/** Which call a request is, beyond its `callId`. */
function callKeyOf(call: KitCallRequest): string {
  return `${call.agentId}|${call.sessionId}|${call.tool}`;
}

/** Cut text to the wire's bound, never inside a character. */
function bound(text: string): string {
  if (text.length <= WIRE_MESSAGE_MAX) return text;
  const kept = text.slice(0, WIRE_MESSAGE_MAX);
  const last = kept.charCodeAt(kept.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? kept.slice(0, -1) : kept;
}

/** Whether a runner's answer is past the output bound or one frame. */
function tooLarge(answer: KitRunnerOutcome): boolean {
  try {
    if (jsonByteLength(answer) > AGENT_COMPUTER_MAX_BODY_BYTES) return true;
    if (!answer.ok) return false;
    const shown = answer.images ? { output: answer.output, images: answer.images } : answer.output;
    return jsonByteLength(shown) > AGENT_COMPUTER_MAX_TOOL_OUTPUT_BYTES;
  } catch {
    return false;
  }
}

/**
 * The runner's answer as the wire carries it: a refusal's text cut to the
 * bound and its in-process payload dropped, then checked whole.
 */
function wireAnswerOf(answer: KitRunnerOutcome): KitCallAnswer {
  const plain: KitRunnerOutcome = answer.ok
    ? answer
    : { ok: false, code: answer.code, message: bound(answer.message) };
  const parsed = KitCallAnswerSchema.safeParse(plain);
  if (parsed.success) return parsed.data;
  return tooLarge(plain) ? KIT_ANSWER_TOO_LARGE : KIT_INVALID_ANSWER;
}

/** The kit tool failed in a way that left no answer of its own. */
const KIT_FAILED: KitCallAnswer = {
  ok: false,
  code: 'kit_failed',
  message: 'That tool failed on this computer.',
};

/** A call that names no kit tool this computer runs. */
const KIT_TOOL_NOT_FOUND: KitCallAnswer = {
  ok: false,
  code: 'tool_not_found',
  message: 'No such kit tool here.',
};

/** A call for an agent this computer does not hold: nothing runs. */
const KIT_AGENT_NOT_PLACED: KitCallAnswer = {
  ok: false,
  code: 'agent_not_placed',
  message: 'That agent is not on this computer.',
};

/**
 * The plain context the kit runner gets for one call. The agent's folder is
 * this computer's placement, and only while the home vouches the agent live.
 */
function contextOf(call: KitCallRequest, placement: KitPlacement): KitCallContext {
  return {
    agentId: call.agentId,
    sessionId: call.sessionId,
    ...(call.runId !== undefined ? { runId: call.runId } : {}),
    callerFacts: call.callerFacts.agentLive
      ? {
          agentPath: placement.homePath,
          ...(placement.name !== undefined ? { agentName: placement.name } : {}),
        }
      : {},
  };
}

/** Serves the home's kit calls on this computer, one run per `callId`. */
export class KitServer {
  private readonly ledger = new Map<string, KitEntry>();

  /**
   * Start with an empty ledger: this process has run no kit call yet.
   *
   * @param runner - Runs each kit tool: this computer's kit runner.
   * @param toolIdOf - The kit tool a call's MCP name stands for.
   * @param placementOf - This computer's own placement of an agent (W11).
   * @param options - See {@link KitServerOptions}.
   */
  constructor(
    private readonly runner: KitRunner,
    private readonly toolIdOf: KitToolIdOf,
    private readonly placementOf: KitPlacementOf,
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
        if (callId !== undefined) this.cancel(callId);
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
    if (known) {
      return known.call === callKeyOf(call) ? known.outcome : Promise.resolve(KIT_CALL_ID_REUSED);
    }
    const abort = new AbortController();
    const run = Promise.resolve()
      .then(() => this.placementOf(call.agentId))
      .then((placement) => {
        if (placement === undefined) return KIT_AGENT_NOT_PLACED;
        const toolId = this.toolIdOf(call.tool);
        if (toolId === undefined || !this.runner.runs(toolId)) return KIT_TOOL_NOT_FOUND;
        return this.runner.call(toolId, call.input, contextOf(call, placement), abort.signal);
      });
    const outcome = run.then(wireAnswerOf, () => KIT_FAILED);
    const entry: KitEntry = { outcome, abort, call: callKeyOf(call) };
    this.ledger.set(call.callId, entry);
    void outcome.then(() => {
      entry.keptUntil = this.now() + this.keepMs();
    });
    return outcome;
  }

  /** The home gave the call up: abort it, and forget it in time even if it never finishes. */
  private cancel(callId: string): void {
    const entry = this.ledger.get(callId);
    if (!entry) return;
    entry.abort.abort();
    entry.keptUntil ??= this.now() + this.keepMs();
  }

  private keepMs(): number {
    return this.options.keepMs ?? KIT_OUTCOME_KEEP_MS;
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
