/**
 * Waking a chat whose background work ended with no turn after it, so a chat
 * never sits waiting on work that will never report.
 *
 * Two events wake, each once, through the run record's wake door
 * (`runs/index.ts` `wakeChat`, source `background`), keyed by the chat and the
 * event so a second telling saves nothing:
 *
 * - **DorkOS ended the work at the four-hour ceiling** ({@link backgroundEndedWake}),
 *   settled, with jobs. Every runtime reports its endings through one hook
 *   (`runtimes/shared/background/background-endings.ts`), so this covers them
 *   all. The woken turn takes the `background_stopped` note the same ending
 *   owed it first (`session/turn-cutoff/background-ended.ts`). A pause or a
 *   credits unlink ended the work on purpose and wakes nobody. A slot reclaim
 *   only leaves its note: it happens when every slot is full, so its woken turn
 *   would reclaim the next chat's slot, and that chat's wake the next. A
 *   shutdown reports no ending, and the next boot wakes the chat itself
 *   (`runs/recovery/lost-work.ts`).
 * - **Work a turn ended holding went away** ({@link heldWorkGoneWake}) and no
 *   later turn ran, in any chat: a helper died, a process crashed, a delivery
 *   expired (`conversations/chat-messages/report-back/held-work-watch.ts`).
 *
 * ## It never loops
 *
 * A shell that never ends would hit the ceiling every four hours, and a wake
 * each time would run the chat for ever. So a chat whose latest run is a
 * background wake's own is not woken again: the work that ended was set going
 * by that wake's turn, or by nothing since. Any other run in the chat (a
 * person's message, another chat's, a to-do) starts the count over. A chat a
 * room, a schedule or a heartbeat drives is left to it, as the restart wake
 * leaves a room's or a task's.
 *
 * A wake always names the chat's folder (the one this computer last saw it
 * in, else the default folder, as the sign-in resume does) and starts only in
 * a chat still stored there: an event can outlive its chat, and a wake must
 * never make a new one. It runs no stronger than the chat's latest turn: held
 * when that turn was, and inside a teammate's limit when a teammate's room
 * turn started its chain (`core/turn-power/carry-on-ceiling.ts`).
 *
 * Space side, beside the other wake sources' helpers (`wakes.ts`): the computer
 * side's hook only hands it the ending. Startup hands in the wake door and the
 * chat's latest run, so it reads the record through nothing else.
 *
 * @module services/runs/effects/background-wake
 */
import type { BackgroundEnding } from '@dorkos/shared/agent-runtime';
import { wakeStartKey, type TurnOrigin, type WakeRequest } from '@dorkos/shared/turn-port';
import { logError, logger } from '../../../lib/logger.js';

/**
 * What the agent reads when DorkOS stopped its chat's background work. Agent-facing, plain and short.
 *
 * @internal Exported for testing.
 */
export const BACKGROUND_ENDED_WAKE_MESSAGE =
  "DorkOS stopped this chat's background work before it finished. " +
  'Check what you were waiting on and carry on.';

/**
 * The same, when DorkOS could not confirm all of it stopped: it never says "stopped".
 *
 * @internal Exported for testing.
 */
export const BACKGROUND_MAY_REMAIN_WAKE_MESSAGE =
  "DorkOS tried to end this chat's background work before it finished, and some of it " +
  'may still be running. Check what you were waiting on and carry on.';

/**
 * What the agent reads when work its last turn waited on ended and nothing woke the chat.
 *
 * @internal Exported for testing.
 */
export const HELD_WORK_GONE_WAKE_MESSAGE =
  'The background work this chat was waiting on has ended, and nothing woke the chat. ' +
  'Check what you were waiting on and carry on.';

/** The start key every background wake's run is made under, before its event id. */
const BACKGROUND_WAKE_KEY = wakeStartKey('background', '');

/** The endings DorkOS chose for its own upkeep, which owe the chat a wake. */
const WAKING_ENDINGS: ReadonlySet<BackgroundEnding['reason']> = new Set(['ceiling']);

/** Chats something else drives: their own turns come from it. */
const DRIVEN: ReadonlySet<TurnOrigin['kind']> = new Set(['room', 'schedule', 'heartbeat']);

/** The chat's latest run, as much of it as the guard reads. */
interface LatestRun {
  /** The key the run was made under, or null. */
  startKey: string | null;
  /** What started it, or null. */
  origin: TurnOrigin | null;
}

/** What a background wake needs; startup hands these in. */
export interface BackgroundWakeDeps {
  /** Save one event's wake (the run record's `wakeChat`). */
  wake: (request: WakeRequest) => boolean;
  /** The chat's canonical id, from any id it is known by. */
  canonicalId: (sessionId: string) => Promise<string>;
  /** The chat's latest run in the run record, if it has one. */
  latestRun: (sessionId: string) => LatestRun | undefined;
  /**
   * The ceiling a turn nobody asked for carries in this chat (`ceilingForCarryOn`): the chat's
   * hold (DOR-3037) and the teammate's limit its latest turn ran under. Required: a wake must
   * never run stronger than the turn that set the work going.
   */
  ceilingOf: (
    sessionId: string
  ) => Pick<
    WakeRequest['start'],
    'permissionCeiling' | 'continuationHold' | 'carriedMarks' | 'continues'
  >;
  /** The folder the chat runs in: where this computer last saw it, else the default folder. */
  cwdOf: (sessionId: string) => string;
}

/** Why a chat is not woken, or null when it may be. */
function declined(last: LatestRun | undefined): string | null {
  if (last?.startKey?.startsWith(BACKGROUND_WAKE_KEY)) return 'its latest turn was such a wake';
  if (last?.origin && DRIVEN.has(last.origin.kind)) return `a ${last.origin.kind} drives it`;
  return null;
}

/**
 * Wake one chat once for one background event. Never throws.
 *
 * @param deps - The wake door and the reads.
 * @param sessionId - Any id the chat is known by.
 * @param eventOf - The event's id, from the chat's canonical id.
 * @param content - What the agent reads.
 * @returns Whether this call saved the wake.
 */
async function wakeOnce(
  deps: BackgroundWakeDeps,
  sessionId: string,
  eventOf: (chat: string) => string,
  content: string
): Promise<boolean> {
  try {
    const chat = await deps.canonicalId(sessionId).catch(() => sessionId);
    const why = declined(deps.latestRun(chat));
    if (why !== null) {
      logger.info('[background-wake] not waking the chat', { sessionId: chat, because: why });
      return false;
    }
    const cwd = deps.cwdOf(chat);
    return deps.wake({
      sourceKind: 'background',
      eventId: eventOf(chat),
      onlyIfChatExists: { cwd },
      start: {
        sessionId: chat,
        cwd,
        content,
        // Nobody asked: DorkOS carries the chat on, adding no power to it.
        origin: { kind: 'resume' },
        tier: 'owner',
        // Never stronger than the chat's latest turn: its hold, and a teammate's limit.
        ...deps.ceilingOf(chat),
      },
    });
  } catch (err) {
    logger.warn('[background-wake] could not wake the chat', { sessionId, ...logError(err) });
    return false;
  }
}

/**
 * The wake owed when DorkOS ended a chat's background work at the ceiling:
 * once per settled ending that took jobs, keyed `ended:<chat>:<reason>:<at>`.
 *
 * @param deps - The wake door and the reads.
 */
export function backgroundEndedWake(
  deps: BackgroundWakeDeps
): (ending: BackgroundEnding) => Promise<boolean> {
  return async (ending: BackgroundEnding): Promise<boolean> => {
    if (ending.outcome === 'pending' || ending.jobs <= 0) return false;
    if (!WAKING_ENDINGS.has(ending.reason)) return false;
    return wakeOnce(
      deps,
      ending.sessionId,
      (chat) => `ended:${chat}:${ending.reason}:${ending.at}`,
      ending.outcome === 'ended'
        ? BACKGROUND_ENDED_WAKE_MESSAGE
        : BACKGROUND_MAY_REMAIN_WAKE_MESSAGE
    );
  };
}

/**
 * The wake owed when work a chat's turn ended holding went away and no later
 * turn ran: once per watch, keyed `held:<chat>:<since>`.
 *
 * @param deps - The wake door and the reads.
 */
export function heldWorkGoneWake(
  deps: BackgroundWakeDeps
): (sessionId: string, since: number) => Promise<boolean> {
  return (sessionId: string, since: number): Promise<boolean> =>
    wakeOnce(deps, sessionId, (chat) => `held:${chat}:${since}`, HELD_WORK_GONE_WAKE_MESSAGE);
}
