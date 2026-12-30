/**
 * A turn gets its agent program first, and only then starts.
 *
 * A computer runs only so many agent programs at once, so a turn may wait up to
 * `SESSIONS.WARM_SLOT_WAIT_MS` for one. Wrapped outside every other decorator
 * (`core/runtime-seam/decorate-runtime.ts`), so the pause check, the agent's level, the level
 * record, the turn's marks and rules, and everything the runtime builds its
 * launch from are all read once the program is in hand.
 *
 * A message with a queue row gets its program before its turn starts at all
 * (`session/message-dispatcher/slot-hold.ts`); its chat holds that program
 * already, so it never waits here. A runtime with no such limit declares no
 * `claimTurnSlot` and passes through untouched.
 *
 * @module services/session/turn-port/pause/wait-for-turn-slot
 */
import type {
  AgentRuntime,
  CommandIntentOpts,
  DeliverIntoTurnOpts,
  InterruptReceipt,
  MessageOpts,
  RuntimeDeliveryResult,
} from '@dorkos/shared/agent-runtime';
import type { RuntimeCommandIntentId } from '@dorkos/shared/command-intents';
import { stoppedBeforeStart, turnNotStarted } from '@dorkos/shared/dispatch-hold';
import { SLOT_WAIT_STATUS, SLOT_WAIT_TEXT } from '@dorkos/shared/schemas';
import type { StreamEvent } from '@dorkos/shared/types';
import { SESSIONS } from '../../../../config/constants.js';
import { turnFacts } from '../facts.js';
import { pausedAgentOfSessionHere } from './pause-set.js';

/** How often a waiting turn says so again: well inside the stall guard's windows. */
const BEAT_MS = 60_000;

/** What ended a wait, or `beat` while it lasts. */
type WaitStep = 'answered' | 'stopped' | 'beat';

/** One turn waiting for its program. */
interface Waiter {
  sessionId: string;
  stop(): void;
}

/** `work`, or `'beat'` after `ms`. */
async function orBeat(work: Promise<WaitStep>, ms: number): Promise<WaitStep> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const beat = new Promise<'beat'>((resolve) => {
    timer = setTimeout(() => resolve('beat'), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([work, beat]);
  } finally {
    clearTimeout(timer);
  }
}

/** One turn, started once its program is free and holding it until the turn ends. */
async function* withSlot(
  claim: NonNullable<AgentRuntime['claimTurnSlot']>,
  waiters: Set<Waiter>,
  sessionId: string,
  opts: MessageOpts | undefined,
  run: () => AsyncGenerator<StreamEvent>
): AsyncGenerator<StreamEvent> {
  let settle!: (step: WaitStep) => void;
  const settled = new Promise<WaitStep>((resolve) => (settle = resolve));
  let release: (() => void) | undefined;
  let waited = false;
  // Stopped, or its reader left. From then on a program given to it goes back,
  // and one it was given a moment before does too.
  let over = false;
  const now = Date.now();
  const answer = claim(sessionId, {
    since: now,
    until: now + SESSIONS.WARM_SLOT_WAIT_MS,
    goesFirst: false,
    turn: opts ?? {},
    isWanted: () => !over,
    onAnswer: (given) => {
      if (over) return given?.();
      release = given;
      settle('answered');
    },
  });
  if (answer.ready) {
    release = answer.release;
  } else {
    waited = true;
    const leave = (): void => {
      if (over) return;
      over = true;
      answer.cancel();
      release?.();
    };
    const waiter: Waiter = {
      sessionId,
      stop: () => {
        leave();
        settle('stopped');
      },
    };
    waiters.add(waiter);
    let step: WaitStep = 'beat';
    try {
      // A program that frees at once answers here, so its turn says nothing of a wait.
      step = await orBeat(settled, 0);
      while (step === 'beat') {
        yield {
          type: 'system_status',
          // Claude Code is the one runtime that hands out slots, so this names its limit.
          data: {
            message: SLOT_WAIT_TEXT,
            status: SLOT_WAIT_STATUS,
            reason: 'claude_agents_full',
          },
        };
        step = await orBeat(settled, BEAT_MS);
      }
    } finally {
      waiters.delete(waiter);
      if (step === 'beat') leave();
    }
    if (over) return yield* stoppedBeforeStart(sessionId);
    if (!release) {
      return yield* turnNotStarted(
        sessionId,
        'warm-ceiling',
        'Every agent here stayed busy too long, so this didn’t start. Send it again.',
        'no agent program came free in time'
      );
    }
  }
  try {
    // Asked again after a wait: whoever sent it must still be allowed to.
    const runId = opts?.runId;
    if (waited && runId !== undefined && turnFacts()?.dispatcher.callerGone?.(runId) === true) {
      return yield* turnNotStarted(
        sessionId,
        'caller-revoked',
        'Whoever sent this no longer has access, so it didn’t start.',
        'its key or token stopped working in the wait'
      );
    }
    yield* run();
  } finally {
    release?.();
  }
}

/**
 * A note added to a chat, which may boot that chat's program. It tries once for
 * one, closing an idle program if it must, and never waits: with every one busy
 * the note is refused, and the next turn carries it.
 */
async function stageWithSlot(
  claim: NonNullable<AgentRuntime['claimTurnSlot']>,
  sessionId: string,
  stage: () => Promise<RuntimeDeliveryResult>
): Promise<RuntimeDeliveryResult> {
  const now = Date.now();
  const release = await new Promise<(() => void) | undefined>((resolve) => {
    const answer = claim(sessionId, {
      since: now,
      until: now,
      goesFirst: false,
      isWanted: () => true,
      onAnswer: resolve,
    });
    if (answer.ready) resolve(answer.release);
  });
  if (!release) return { delivered: false, reason: 'no-free-program' };
  try {
    return await stage();
  } finally {
    release();
  }
}

/**
 * Wrap a runtime so each turn has its agent program before anything else about
 * it is decided. A Stop on a turn still waiting ends the wait, and is answered
 * here: the runtime has no turn yet.
 *
 * @param runtime - The runtime being registered, in every other decorator.
 * @returns A proxy over the runtime.
 */
export function waitForTurnSlot(runtime: AgentRuntime): AgentRuntime {
  const claim = runtime.claimTurnSlot?.bind(runtime);
  if (!claim) return runtime;
  const waiters = new Set<Waiter>();
  const keyOf = (id: string): string => runtime.getInternalSessionId(id) ?? id;
  // The pause hold inside refuses this one at once: it must not wait to hear so.
  const isHeld = (id: string, opts?: MessageOpts): boolean =>
    pausedAgentOfSessionHere(id, () => runtime.getSessionCwd?.(id), opts) !== undefined;
  return new Proxy(runtime, {
    get(target, prop) {
      if (prop === 'sendMessage') {
        return (sessionId: string, content: string, opts?: MessageOpts) =>
          isHeld(sessionId, opts)
            ? target.sendMessage(sessionId, content, opts)
            : withSlot(claim, waiters, sessionId, opts, () =>
                target.sendMessage(sessionId, content, opts)
              );
      }
      if (prop === 'executeCommandIntent') {
        return (sessionId: string, intent: RuntimeCommandIntentId, opts?: CommandIntentOpts) =>
          isHeld(sessionId, opts)
            ? target.executeCommandIntent(sessionId, intent, opts)
            : withSlot(claim, waiters, sessionId, opts, () =>
                target.executeCommandIntent(sessionId, intent, opts)
              );
      }
      if (prop === 'deliverIntoTurn' && target.deliverIntoTurn) {
        const deliver = target.deliverIntoTurn.bind(target);
        return (sessionId: string, content: string, opts: DeliverIntoTurnOpts) =>
          opts.mode === 'stage'
            ? stageWithSlot(claim, sessionId, () => deliver(sessionId, content, opts))
            : deliver(sessionId, content, opts);
      }
      if (prop === 'interruptQuery') {
        return async (sessionId: string): Promise<InterruptReceipt> => {
          const mine = [...waiters].filter((one) => keyOf(one.sessionId) === keyOf(sessionId));
          if (mine.length === 0) return target.interruptQuery(sessionId);
          for (const one of mine) one.stop();
          return { outcome: 'acked', runtime: target.type };
        };
      }
      // Receiver is the real target, so methods touching private fields resolve.
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
