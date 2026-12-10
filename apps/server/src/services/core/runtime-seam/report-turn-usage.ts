/**
 * One `agent_turn_completed` usage event per agent turn, on every runtime
 * (DOR-5004).
 *
 * The harvest runs for every turn, whatever tracing is set to: the tracing
 * wrap is left off the runtime when tracing is off, so it cannot carry this.
 * Whether anything leaves is decided at the send, by the usage reporter's
 * consent and its daily allowance.
 *
 * The turn never notices it: every event passes through untouched and in
 * order, the record is built only after the stream has ended, and a fold or a
 * send that throws is swallowed here.
 *
 * @module services/core/runtime-seam/report-turn-usage
 */
import type {
  AgentRuntime,
  LiveSessionRef,
  MessageOpts,
  SessionEndReason,
} from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { reportAgentTurnCompleted } from '../../../lib/telemetry-events/product-events.js';
import { createTurnUsageFold, type StreamEnd, type TurnUsageFold } from './turn-usage-fold.js';

/** Whether a tool name is one of DorkOS's own, as the named runtime spells it. */
export type IsDorkosTool = (runtime: string, name: string) => boolean;

/** Whether the runtime says its status `costUsd` is a running total; unreadable reads as no. */
function costIsRunningTotal(runtime: AgentRuntime): boolean {
  try {
    return runtime.getCapabilities().costUsdIsRunningTotal === true;
  } catch {
    return false;
  }
}

/** Pass a send's hold handshake through, noting when the runtime held the turn back. */
function noteHolds(opts: MessageOpts | undefined, onHeld: () => void): MessageOpts | undefined {
  const handshake = opts?.dispatchHold;
  if (handshake === undefined) return opts;
  return {
    ...opts,
    dispatchHold: {
      proceed: () => handshake.proceed(),
      hold: (waitingOn) => {
        const held = handshake.hold(waitingOn);
        if (held) onHeld();
        return held;
      },
    },
  };
}

/** A turn in flight: its fold, and whether a stop was asked for. */
interface OpenTurn {
  fold: TurnUsageFold;
  stopRequested: boolean;
}

/** One send, observed. Reports once, after the stream ends, unless the runtime held it back. */
async function* observeTurn(
  target: AgentRuntime,
  isDorkosTool: IsDorkosTool,
  turns: Map<string, OpenTurn>,
  sessionId: string,
  content: string,
  opts: MessageOpts | undefined
): AsyncGenerator<StreamEvent> {
  const runtime = target.type;
  const turn: OpenTurn = {
    fold: createTurnUsageFold({
      runtime,
      isDorkosTool: (name) => isDorkosTool(runtime, name),
      costIsRunningTotal: costIsRunningTotal(target),
    }),
    stopRequested: false,
  };
  let held = false;
  let end: StreamEnd = 'abandoned';
  const startedAt = Date.now();
  turns.set(sessionId, turn);
  try {
    for await (const event of target.sendMessage(
      sessionId,
      content,
      noteHolds(opts, () => (held = true))
    )) {
      turn.fold.see(event);
      yield event;
    }
    end = 'finished';
  } catch (err) {
    end = 'threw';
    throw err;
  } finally {
    if (turns.get(sessionId) === turn) turns.delete(sessionId);
    if (!held) {
      try {
        reportAgentTurnCompleted(
          turn.fold.harvest(end, Date.now() - startedAt, turn.stopRequested)
        );
      } catch {
        // Telemetry never fails the turn it counts.
      }
    }
  }
}

/**
 * Wrap a runtime so each of its turns reports one `agent_turn_completed`.
 *
 * @param runtime - The runtime being registered.
 * @param isDorkosTool - How to tell DorkOS's own tools, as each runtime spells them.
 */
export function reportTurnUsage(runtime: AgentRuntime, isDorkosTool: IsDorkosTool): AgentRuntime {
  /** The open turn, by session: `sendMessage` is single-flight per session. */
  const turns = new Map<string, OpenTurn>();
  const noteStop = (sessionId: string) => {
    const turn = turns.get(sessionId);
    if (turn) turn.stopRequested = true;
  };
  return new Proxy(runtime, {
    get(target, prop) {
      if (prop === 'sendMessage') {
        return (sessionId: string, content: string, opts?: MessageOpts) =>
          observeTurn(target, isDorkosTool, turns, sessionId, content, opts);
      }
      if (prop === 'interruptQuery' && typeof target.interruptQuery === 'function') {
        return (sessionId: string) => {
          noteStop(sessionId);
          return target.interruptQuery(sessionId);
        };
      }
      if (prop === 'endSessionsWhere' && typeof target.endSessionsWhere === 'function') {
        return (belongs: (session: LiveSessionRef) => boolean, reason?: SessionEndReason) =>
          target.endSessionsWhere((session) => {
            const picked = belongs(session);
            if (picked) noteStop(session.sessionId);
            return picked;
          }, reason);
      }
      // Receiver is the real target (not the proxy) so getters/methods that
      // touch private fields resolve against the instance that owns them.
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
