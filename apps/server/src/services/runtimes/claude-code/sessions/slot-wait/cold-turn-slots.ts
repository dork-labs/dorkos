/**
 * The warm ceiling for turns with Warm agents off (DOR-5754, ADR 261223-012246).
 *
 * With `runtimes.claudeCode.persistentSession` off, every turn starts its own
 * Claude program and ends it with the turn (`executeSdkQuery`). Those programs
 * are the same scarce resource as warm ones, so they wait on the same ceiling:
 * a cold turn starts only while warm processes plus running cold turns are
 * below it. Room turns and a person's own turns pass no other limit there.
 *
 * A full ceiling is a wait, said the same way the warm path says it
 * ({@link slotWaitEvent}, again on every {@link SLOT_WAIT_BEAT_MS}), and gives
 * up only after {@link SESSIONS.WARM_SLOT_WAIT_MS}, with the warm path's words.
 *
 * @module services/runtimes/claude-code/sessions/slot-wait/cold-turn-slots
 */
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import type { AgentSession } from '../../agent-types.js';
import { executeSdkQuery } from '../../messaging/message-sender.js';
import type { MessageSenderOpts } from '../../messaging/message-sender-shared.js';
import { SESSIONS } from '../../../../../config/constants.js';
import { SLOT_WAIT_BEAT_MS, slotWaitEvent, warmCeilingNotStarted } from './open-turn-window.js';
import { resolveMaxWarmSessions } from './warm-ceiling-size.js';

/** Cold turns holding a program right now. */
const running = new Set<symbol>();

/** Waiting turns, each woken when a cold turn ends. */
const waiters = new Set<() => void>();

/** How many cold turns hold a program now, for the process count Control Center shows. */
export function coldTurnsRunning(): number {
  return running.size;
}

/** What a cold turn's wait reads and runs. Replaced in tests. */
interface ColdTurnDeps {
  /** The warm ceiling in force. */
  ceiling?: () => number;
  /** How long to wait before giving up. */
  waitMs?: number;
  /** How often to say the turn is still waiting. */
  beatMs?: number;
  /** Starts the turn's own program and streams it; `executeSdkQuery` by default. */
  run?: () => AsyncIterable<StreamEvent>;
}

/** Resolves on the next release, or after `ms`, whichever is first. */
function nextChance(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const wake = () => {
      clearTimeout(timer);
      waiters.delete(wake);
      resolve();
    };
    const timer = setTimeout(wake, ms);
    waiters.add(wake);
  });
}

/** Run one cold turn once a program is free under the warm ceiling. */
async function* withColdTurnSlot(
  sessionId: string,
  run: () => AsyncIterable<StreamEvent>,
  warmLive: () => number,
  deps: ColdTurnDeps
): AsyncGenerator<StreamEvent> {
  const ceiling = deps.ceiling ?? (() => resolveMaxWarmSessions());
  const waitMs = deps.waitMs ?? SESSIONS.WARM_SLOT_WAIT_MS;
  const beatMs = deps.beatMs ?? SLOT_WAIT_BEAT_MS;
  const deadline = Date.now() + waitMs;
  let said = 0;
  while (warmLive() + running.size >= ceiling()) {
    const left = deadline - Date.now();
    if (left <= 0) {
      yield* warmCeilingNotStarted(
        sessionId,
        `cannot start session ${sessionId}: ${ceiling()} Claude programs already, and none came free within ${Math.round(waitMs / 1000)}s`
      );
      return;
    }
    if (Date.now() >= said) {
      yield slotWaitEvent();
      said = Date.now() + beatMs;
    }
    await nextChance(Math.min(left, beatMs));
  }
  const slot = Symbol(sessionId);
  running.add(slot);
  try {
    yield* run();
  } finally {
    running.delete(slot);
    for (const wake of [...waiters]) wake();
  }
}

/**
 * One turn with Warm agents off: its own program, started once the warm
 * ceiling has room. The runtime's resume path calls this in place of
 * `executeSdkQuery`.
 *
 * @param pumps - The warm pool, counted against the same ceiling
 * @param sessionId - The chat
 * @param content - The message
 * @param session - Its in-memory state
 * @param opts - The sender's dependencies
 * @param messageOpts - The caller's overrides
 * @param deps - Test seams: the ceiling, the waits and the turn itself
 */
export function coldSdkTurn(
  pumps: { liveCount(): number },
  sessionId: string,
  content: string,
  session: AgentSession,
  opts: MessageSenderOpts,
  messageOpts?: MessageOpts,
  deps: ColdTurnDeps = {}
): AsyncGenerator<StreamEvent> {
  const run = deps.run ?? (() => executeSdkQuery(sessionId, content, session, opts, messageOpts));
  return withColdTurnSlot(sessionId, run, () => pumps.liveCount(), deps);
}
