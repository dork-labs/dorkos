/**
 * The warm ceiling for turns with Warm agents off (DOR-5754, ADR 261223-012246).
 *
 * With `runtimes.claudeCode.persistentSession` off, every turn starts its own
 * Claude program and ends it with the turn (`executeSdkQuery`). Those programs
 * are the same scarce resource as warm ones, so they wait on the same ceiling
 * and in the same line (`slot-line.ts`). Room turns and a person's own turns pass no other limit there.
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
import { waitsBehindReclaimGrace } from './warm-pool-options.js';
import type { SessionPumpRegistry } from '../session-pump-registry.js';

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

/** The warm pool, whose one line a cold turn waits in too. */
export type ColdTurnPool = Pick<SessionPumpRegistry, 'startColdProgram'>;

/** `'beat'` after `ms`, unless `work` settles first. */
async function orBeat<T>(work: Promise<T>, ms: number): Promise<T | 'beat'> {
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

/** Run one cold turn once a program is free under the warm ceiling. */
async function* withColdTurnSlot(
  sessionId: string,
  run: () => AsyncIterable<StreamEvent>,
  pool: ColdTurnPool,
  goesFirst: boolean,
  deps: ColdTurnDeps
): AsyncGenerator<StreamEvent> {
  const ceiling = deps.ceiling ?? (() => resolveMaxWarmSessions());
  const waitMs = deps.waitMs ?? SESSIONS.WARM_SLOT_WAIT_MS;
  const beatMs = deps.beatMs ?? SLOT_WAIT_BEAT_MS;
  let left = false;
  const starting = pool.startColdProgram(sessionId, {
    ceiling,
    deadline: Date.now() + waitMs,
    goesFirst,
    isWanted: () => !left,
  });
  let ended: (() => void) | undefined;
  try {
    // A free slot answers within the same beat, so a turn that does not wait says nothing.
    let answer = await orBeat(starting, 0);
    while (answer === 'beat') {
      yield slotWaitEvent();
      answer = await orBeat(starting, beatMs);
    }
    ended = answer;
    if (!ended) {
      yield* warmCeilingNotStarted(
        sessionId,
        `cannot start session ${sessionId}: ${ceiling()} Claude programs already, and none came free within ${Math.round(waitMs / 1000)}s`
      );
      return;
    }
    yield* run();
  } finally {
    // A reader that left mid-wait: the slot goes back the moment it is given.
    left = true;
    if (ended) ended();
    else void starting.then((end) => end?.());
  }
}

/**
 * One turn with Warm agents off: its own program, started once the warm
 * ceiling has room. The runtime's resume path calls this in place of
 * `executeSdkQuery`.
 *
 * @param pumps - The warm pool, whose ceiling and line it shares
 * @param sessionId - The chat
 * @param content - The message
 * @param session - Its in-memory state
 * @param opts - The sender's dependencies
 * @param messageOpts - The caller's overrides
 * @param deps - Test seams: the ceiling, the waits and the turn itself
 */
export function coldSdkTurn(
  pumps: ColdTurnPool,
  sessionId: string,
  content: string,
  session: AgentSession,
  opts: MessageSenderOpts,
  messageOpts?: MessageOpts,
  deps: ColdTurnDeps = {}
): AsyncGenerator<StreamEvent> {
  const run = deps.run ?? (() => executeSdkQuery(sessionId, content, session, opts, messageOpts));
  return withColdTurnSlot(sessionId, run, pumps, !waitsBehindReclaimGrace(messageOpts), deps);
}
