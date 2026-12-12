/**
 * Telling whoever started a piece of work about the turns the agent takes on
 * it later, on its own (DOR-2717), read from the run record (spec
 * `turns-survive-restarts` §3.4.1, T17b part 2c).
 *
 * A caller that dispatched a turn (a relay message, a scheduled run) is done
 * when that turn ends, but the agent may hand the work to a background helper,
 * end its turn with "I will report back", and give the answer in a turn it
 * opens itself later. Such a turn has a run the runtime opened
 * (`openedBy: 'runtime'`). A follower here watches the chat's runs and is
 * handed each runtime-opened run once it has ended: its words from the run's
 * events, its error from the run's failure line, and whether more may come
 * from the computer face's `holdsBackgroundWork`.
 *
 * A turn the agent opens carries no label saying which request it answers.
 * Once anyone else starts a run in the chat (a person, a room, a task, another
 * relay message), a later turn may be answering that, so every follow of the
 * chat ends there as `superseded`. A newer follow by the same kind of caller
 * replaces an older one for the same reason.
 *
 * @module services/runs/late-runs
 */
import type { StreamEvent } from '@dorkos/shared/types';
import { isNonFatalErrorCode } from '@dorkos/shared/run-outcome';
import { SESSION_RELAY_MAX_MESSAGE_LENGTH } from '@dorkos/shared/session-relay';
import { SESSIONS } from '../../config/constants.js';
import { logError, logger } from '../../lib/logger.js';
import type { SpaceTurnPort } from './turn-port.js';
import type { TurnRun } from './run-types.js';

/** What a follower reads of the space face. */
export type LateRunsPort = Pick<
  SpaceTurnPort,
  'watch' | 'watchEvents' | 'list' | 'holdsBackgroundWork' | 'lateRunWords'
>;

/**
 * One later turn, as handed to a follower.
 *
 * @internal Exported for testing.
 */
export interface LateRun {
  /** Everything the agent said in the turn. */
  text: string;
  /** Why the turn failed, when it did. */
  error?: string;
  /** Whether the agent still holds background work, so another late turn may follow. */
  continuing: boolean;
}

/**
 * Why a follow ended: `final`, the agent ended a turn holding no more work;
 * `expired`, its window passed; `superseded`, other work reached the chat;
 * `stopped`, the caller ended it.
 *
 * @internal Exported for testing.
 */
export type LateFollowEnd = 'final' | 'expired' | 'superseded' | 'stopped';

/** What {@link followLateRuns} follows, for how long, and who it tells. */
export interface FollowLateRunsOptions {
  /** Which kind of caller follows: a newer follow replaces an older one within a kind. */
  owner: string;
  /** The chat, by any id it answers to. */
  chatId: string;
  /** How long to keep following before giving up, in milliseconds. */
  windowMs: number;
  /** Handed each later turn, in order. A throw is logged and swallowed. */
  onTurn: (turn: LateRun) => void;
  /** Told once, after the last turn, why the follow ended. A throw is logged. */
  onEnd?: (reason: LateFollowEnd) => void;
  /** The chat's {@link lateRunsMark} when the caller's own turn ended. */
  sinceMark?: number;
}

/**
 * What every runtime-opened run has said so far, gathered from its first
 * event whether or not anyone follows the chat yet: a follow that starts
 * after the run opened (the caller was still asking whether more may come)
 * still hands the whole turn. One per space face; the face builds it first, so
 * it hears a run's end before any follower does.
 *
 * Bounded: a run's words are let go at its end, followed or not, and at the
 * ceiling a held process keeps background work alive for, if it never ends; and
 * no more than {@link LATE_RUN_WORDS_MAX_CHARS} are kept per run.
 */
export class LateRunWords {
  private readonly said = new Map<string, { text: string; error?: string; stop?: () => void }>();

  /**
   * Start gathering.
   *
   * @param port - The space face's `watch` and `watchEvents`.
   */
  constructor(port: Pick<LateRunsPort, 'watch' | 'watchEvents'>) {
    port.watch((run) => {
      if (run.openedBy !== 'runtime') return;
      if (run.status === 'running' && !this.said.has(run.id)) {
        const said: { text: string; error?: string; stop?: () => void } = { text: '' };
        said.stop = port.watchEvents(run.id, (event) => readWords(said, event));
        this.said.set(run.id, said);
        const ceiling = setTimeout(
          () => this.letGo(run.id),
          SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS
        );
        ceiling.unref?.();
      } else if (run.status === 'ended') {
        this.said.get(run.id)?.stop?.();
        // Kept through this telling, so every follower reads it; then let go.
        setTimeout(() => this.letGo(run.id), 0);
      }
    });
  }

  /**
   * What a run has said, or nothing when it was not heard opening.
   *
   * @param runId - The run.
   */
  of(runId: string): { text: string; error?: string } | undefined {
    return this.said.get(runId);
  }

  /** How many runs' words are held now. */
  get size(): number {
    return this.said.size;
  }

  /** Stop hearing a run and forget its words. */
  private letGo(runId: string): void {
    this.said.get(runId)?.stop?.();
    this.said.delete(runId);
  }
}

/** Live follows, by owner and chat, so a newer one replaces an older one. */
const followers = new Map<string, (reason: LateFollowEnd) => void>();

/** A run somebody other than the agent opened: a caller's, or recovery's. */
const notTheAgents = (run: Pick<TurnRun, 'openedBy'>): boolean => run.openedBy !== 'runtime';

/**
 * Other work whose turn has opened: what ends a follow, as a dispatched turn
 * opening always did. A run still waiting in line has answered nothing yet.
 */
const othersOpened = (run: Pick<TurnRun, 'openedBy' | 'startedAt'>): boolean =>
  notTheAgents(run) && run.startedAt !== null;

/**
 * The chat's mark: the newest place among the runs a caller or recovery
 * opened whose turn has begun. Read when a caller's own turn ends and handed
 * back as `sinceMark`, so a run started in between ends the follow at once.
 *
 * @param port - The space face.
 * @param chatId - The chat.
 */
export function lateRunsMark(port: Pick<LateRunsPort, 'list'>, chatId: string): number {
  return port
    .list(chatId)
    .filter(othersOpened)
    .reduce((mark, run) => Math.max(mark, run.chatSeq), 0);
}

/**
 * Follow a chat's later runtime-opened turns until the agent holds no more
 * work, the window closes, other work reaches the chat, or the caller stops.
 *
 * @param port - The space face.
 * @param opts - What to follow, for how long, and who to tell.
 * @returns Stops following; safe to call more than once.
 */
export function followLateRuns(port: LateRunsPort, opts: FollowLateRunsOptions): () => void {
  const key = `${opts.owner}\u0000${opts.chatId}`;
  followers.get(key)?.('superseded');
  const mark = opts.sinceMark ?? lateRunsMark(port, opts.chatId);
  let ended = false;

  const end = (reason: LateFollowEnd): void => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    unwatch();
    if (followers.get(key) === end) followers.delete(key);
    try {
      opts.onEnd?.(reason);
    } catch (err) {
      logger.warn('[late-runs] a caller could not take the end of a follow', logError(err));
    }
  };

  const hand = async (run: TurnRun, said: { text: string; error?: string }): Promise<void> => {
    const continuing = await port.holdsBackgroundWork(opts.chatId);
    if (ended) return;
    const error = run.endingDetail.failure?.text ?? said.error;
    try {
      opts.onTurn({ text: said.text, ...(error !== undefined ? { error } : {}), continuing });
    } catch (err) {
      logger.warn('[late-runs] a caller could not take a later turn', logError(err));
    }
    if (!continuing) end('final');
  };

  const hear = (run: TurnRun): void => {
    if (ended) return;
    if (notTheAgents(run)) {
      if (othersOpened(run) && run.chatSeq > mark) end('superseded');
      return;
    }
    if (run.status !== 'ended') return;
    const said = port.lateRunWords.of(run.id);
    // A run opened before this process watched it: its words are not known.
    if (!said) return;
    void hand(run, { text: said.text, ...(said.error !== undefined ? { error: said.error } : {}) });
  };

  const unwatch = port.watch(hear, { sessionId: opts.chatId });
  const timer = setTimeout(() => end('expired'), opts.windowMs);
  timer.unref?.();
  followers.set(key, end);
  if (lateRunsMark(port, opts.chatId) > mark) end('superseded');
  return () => end('stopped');
}

/**
 * The most words kept for one later turn: as much as one relay message may carry.
 *
 * @internal Exported for testing.
 */
export const LATE_RUN_WORDS_MAX_CHARS = SESSION_RELAY_MAX_MESSAGE_LENGTH;

/** Add what one event of a later turn said: its words, or the error it ended on. */
function readWords(said: { text: string; error?: string }, event: StreamEvent): void {
  if (event.type === 'text_delta') {
    const room = LATE_RUN_WORDS_MAX_CHARS - said.text.length;
    if (room <= 0) return;
    said.text += ((event.data as { text?: string } | undefined)?.text ?? '').slice(0, room);
  } else if (event.type === 'error') {
    const data = event.data as { message?: string; code?: string } | undefined;
    // A warning the turn carried on from is not the turn failing.
    if (!isNonFatalErrorCode(data?.code))
      said.error ??= data?.message ?? 'The turn reported an error';
  }
}

/**
 * Drop every follower. Tests only.
 *
 * @internal Exported for testing.
 */
export function resetLateRunFollowers(): void {
  for (const end of [...followers.values()]) end('stopped');
}
