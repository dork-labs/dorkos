/**
 * Attach each turn's rules object at the registration seam (gate note §6 step
 * 1): every send builds one from the bound it is sent with and hands it to the
 * computer side's holder before the runtime starts. It changes no argument
 * and no decision.
 *
 * Wired inside the turn-level record in `decorate-runtime.ts`, so the bound it
 * reads is the one the runtime runs under, marks included, and the chat's
 * "set to Full" answer is already this turn's.
 *
 * The builder is space-side code (`core/turn-power/turn-rules/builder.ts`) and
 * the holder lives in the turn port (`session/turn-port/turn-rules/holder.ts`),
 * so startup hands in one function that builds and holds through
 * {@link setTurnRulesAttach} rather than this seam importing either. Until one
 * is handed in, no object is held and each runtime reads its bound the old way.
 *
 * @module services/core/runtime-seam/attach-turn-rules
 */
import type {
  AgentRuntime,
  MessageOpts,
  TurnPermissionCeiling,
} from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';

/** What the seam hands the builder about one send. */
interface TurnRulesRequest {
  /** This computer's own id. */
  computerId: string;
  /**
   * The run record the send belongs to (`MessageOpts.runId`). Absent when it has
   * none: no stand-in is minted, and readers then fall back to the old reader.
   */
  runId?: string;
  /** The chat the turn runs in. */
  sessionId: string;
  /** The bound the turn is sent with. */
  permissionCeiling?: TurnPermissionCeiling;
  /** Whether nobody can answer a card in this turn. */
  unattended: boolean;
}

/**
 * Build one send's rules object and hold it for its chat. It may return how to
 * let go of that object; the seam calls it once the run's stream ends, however
 * it ends.
 */
export type TurnRulesAttach = (request: TurnRulesRequest) => (() => void) | void;

/** Pass a run's events through, then let go of its rules object. */
async function* releaseWhenDone(
  events: AsyncGenerator<StreamEvent>,
  release: () => void
): AsyncGenerator<StreamEvent> {
  try {
    yield* events;
  } finally {
    release();
  }
}

/** This computer's id on a Mac; the computer entry (C16b) hands in its own. */
const COMPUTER_ID = 'local';

let attach: TurnRulesAttach | null = null;

/**
 * Hand in how a send's rules object is built and held. Called once at boot,
 * before any runtime registers; `null` takes it away (a test seam).
 *
 * @param next - Builds the object on the space side and holds it.
 */
export function setTurnRulesAttach(next: TurnRulesAttach | null): void {
  attach = next;
}

/**
 * Wrap a runtime so every send holds a fresh rules object for its chat first.
 *
 * @param runtime - The runtime being registered.
 */
export function attachTurnRules(runtime: AgentRuntime): AgentRuntime {
  return new Proxy(runtime, {
    get(target, prop) {
      if (prop === 'sendMessage') {
        return (sessionId: string, content: string, opts?: MessageOpts) => {
          const release = attach?.({
            computerId: COMPUTER_ID,
            ...(opts?.runId !== undefined ? { runId: opts.runId } : {}),
            sessionId,
            ...(opts?.permissionCeiling !== undefined
              ? { permissionCeiling: opts.permissionCeiling }
              : {}),
            unattended: opts?.unattended === true,
          });
          const events = target.sendMessage(sessionId, content, opts);
          return release ? releaseWhenDone(events, release) : events;
        };
      }
      // Receiver is the real target, so methods touching private fields resolve.
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
