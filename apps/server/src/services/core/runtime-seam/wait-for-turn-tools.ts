/**
 * A turn that starts while the tools it will be shown are still arriving waits
 * for them, briefly, before its runtime builds its tool list.
 *
 * At boot the mini apps' first scan runs behind the open port, and each mini
 * app's agent tools join the capability registry as its server half starts.
 * Every runtime lists DorkOS's tools when a turn launches (Claude Code per
 * dispatch, Codex and OpenCode through a bearer minted per turn), so a turn
 * launched mid-scan would run without them. It waits for the scan instead, for
 * a bounded time set by the composition root, then goes on without them.
 *
 * Wired at the registry's one registration seam (`decorate-runtime.ts`), with
 * the wait injected by startup: this domain reads nothing of the extensions'.
 *
 * @module services/core/runtime-seam/wait-for-turn-tools
 */
import type { AgentRuntime, InterruptReceipt, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';

/**
 * What a turn waits on before it starts, or `undefined` when nothing is
 * pending (the common case: no tick is added to the turn).
 */
type TurnToolsWait = () => Promise<void> | undefined;

let pendingTools: TurnToolsWait = () => undefined;

/**
 * Set what a starting turn waits on. Startup sets the extension system's
 * bounded first-start wait; unset, turns start at once.
 *
 * @param wait - Returns the wait, or `undefined` when nothing is pending. Must
 *   settle within its own bound; a rejection is ignored.
 */
export function setTurnToolsWait(wait: TurnToolsWait): void {
  pendingTools = wait;
}

/** Ends one session's wait; how {@link waitForTurnTools} answers a Stop during it. */
type EndWait = () => void;

/**
 * One send, started once the tools it lists are in. A Stop during the wait
 * ends it there: the runtime is never asked to send, and the turn settles
 * interrupted, as Claude Code's own slot wait does (DOR-3012).
 */
async function* afterTools(
  target: AgentRuntime,
  waiting: Map<string, EndWait>,
  sessionId: string,
  content: string,
  opts: MessageOpts | undefined
): AsyncGenerator<StreamEvent> {
  const pending = pendingTools();
  if (pending) {
    let endWait!: EndWait;
    const stopped = new Promise<'stopped'>((resolve) => (endWait = () => resolve('stopped')));
    waiting.set(sessionId, endWait);
    let outcome: 'stopped' | 'ready';
    try {
      outcome = await Promise.race([
        pending.then(
          () => 'ready' as const,
          () => 'ready' as const
        ),
        stopped,
      ]);
    } finally {
      if (waiting.get(sessionId) === endWait) waiting.delete(sessionId);
    }
    if (outcome === 'stopped') {
      yield {
        type: 'session_status',
        data: { sessionId, terminalReason: 'interrupted', stopWasRequested: true },
      };
      yield { type: 'done', data: { sessionId } };
      return;
    }
  }
  yield* target.sendMessage(sessionId, content, opts);
}

/**
 * Wrap a runtime so each turn it sends waits for {@link setTurnToolsWait}'s
 * wait first. A Stop for a session whose send is still waiting ends that wait
 * and is answered `acked` here: the runtime has no turn yet, and would answer
 * that nothing runs while the turn then started anyway. Everything else passes
 * through untouched.
 *
 * @param runtime - The runtime being registered.
 */
export function waitForTurnTools(runtime: AgentRuntime): AgentRuntime {
  /** The sends still waiting, by session: `sendMessage` is single-flight per session. */
  const waiting = new Map<string, EndWait>();
  return new Proxy(runtime, {
    get(target, prop) {
      if (prop === 'sendMessage') {
        return (sessionId: string, content: string, opts?: MessageOpts) =>
          afterTools(target, waiting, sessionId, content, opts);
      }
      if (prop === 'interruptQuery') {
        return async (sessionId: string): Promise<InterruptReceipt> => {
          const endWait = waiting.get(sessionId);
          if (!endWait) return target.interruptQuery(sessionId);
          endWait();
          return { outcome: 'acked', runtime: target.type };
        };
      }
      // Receiver is the real target, so methods touching private fields resolve.
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
