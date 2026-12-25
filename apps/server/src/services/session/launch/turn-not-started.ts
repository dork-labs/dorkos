/**
 * A turn the runtime refused before the message reached the agent (DOR-2994).
 *
 * A runtime that cannot take a turn (too many warm sessions, a pending
 * question, a crash loop, the wrong account) answers with an `error` and a
 * `done` rather than a throw, so the chat settles instead of hanging. Without a
 * mark, that turn read as one that ran: a chat message it carried was reported
 * delivered while its words never reached the agent. The code says "nothing
 * ran", and the turn settles `failed` with the error's words as the reason.
 *
 * @module services/session/launch/turn-not-started
 */
import { TURN_NOT_STARTED_CODE } from '@dorkos/shared/constants';
import { STOPPED_BEFORE_START } from '@dorkos/shared/schemas';
import type { StreamEvent } from '@dorkos/shared/types';

/** Shared wording for a command that changed between selection and dispatch. */
export const PACKAGE_COMMAND_MESSAGE = 'This command isn’t available in this workspace.';

/**
 * Why a turn never started, carried in the error's `reason`. The error's
 * message is written for the person in the refusing chat; a chat that sent the
 * message needs different words, chosen from this.
 */
export type TurnRefusal =
  | 'warm-ceiling'
  | 'pending-interaction'
  | 'crash-loop'
  | 'account-pin'
  | 'package-command-unavailable'
  | 'runtime-not-ready'
  | 'start-not-recorded'
  | 'stopped-before-start';

/**
 * The terminal pair for a turn refused before any output: an `error` carrying
 * {@link TURN_NOT_STARTED_CODE}, then `done`, so the projector settles rather
 * than pinning `streaming` on a turn that never ran.
 *
 * @param sessionId - The session whose turn was refused.
 * @param refusal - Why, for anyone but the person in this chat.
 * @param message - What the person in this chat reads.
 * @param details - The raw cause, for logs and the error's detail line.
 */
export function* turnNotStarted(
  sessionId: string,
  refusal: TurnRefusal,
  message: string,
  details?: string
): Generator<StreamEvent> {
  yield {
    type: 'error',
    data: {
      message,
      code: TURN_NOT_STARTED_CODE,
      reason: refusal,
      category: 'execution_error',
      ...(details !== undefined ? { details } : {}),
    },
  };
  yield { type: 'done', data: { sessionId } };
}

/**
 * The end of a turn a person stopped before its words went out: stopped, with
 * no error, because nothing went wrong (DOR-5295).
 *
 * @param sessionId - The session whose turn was stopped.
 */
export async function* stoppedBeforeStart(sessionId: string): AsyncGenerator<StreamEvent> {
  yield {
    type: 'session_status',
    data: { sessionId, terminalReason: STOPPED_BEFORE_START, stopWasRequested: true },
  };
  yield { type: 'done', data: { sessionId } };
}

/**
 * Why the turn never reached the agent when `event` says so, else `undefined`.
 *
 * @param event - One event from a turn's stream.
 */
export function notStartedReason(event: StreamEvent): TurnRefusal | undefined {
  if (event.type === 'session_status') {
    const ended = (event.data as { terminalReason?: unknown }).terminalReason;
    return ended === STOPPED_BEFORE_START ? 'stopped-before-start' : undefined;
  }
  if (event.type !== 'error') return undefined;
  const data = event.data as { code?: unknown; reason?: unknown };
  return data.code === TURN_NOT_STARTED_CODE && typeof data.reason === 'string'
    ? (data.reason as TurnRefusal)
    : undefined;
}

/**
 * A turn that ended on an error before the agent said or did anything: a usage
 * limit, or an API it could not reach (DOR-3287). The runtime took the message,
 * so it is in the chat's history and the agent reads it on its next turn, but
 * nobody has read it yet. The turn still settles `ok` for everyone else (a
 * heartbeat must not count a usage limit as its agent failing); only a chat
 * message riding on it has to stop saying it arrived.
 */
export const TURN_NO_ANSWER = 'no-answer';

/** The event types that show the agent read the message and started on it. */
const AGENT_OUTPUT: ReadonlySet<StreamEvent['type']> = new Set<StreamEvent['type']>([
  'text_delta',
  'thinking_delta',
  'tool_call_start',
]);

/**
 * The only events a turn may show and still count as one where the agent did
 * nothing (DOR-4353): bookkeeping about the request and the session. That
 * includes `prompt_suggestion`, the next-prompt suggestion Claude Code carries
 * over from the previous turn: it lands at the start of the next query, before
 * any model request (QA's 0.135.11 gate, W5 and W6), and says nothing about
 * this turn. Anything else (text, thinking, a tool call starting, a held card)
 * is the agent acting. An allow list of exact types, so an event type added
 * later counts as acting.
 */
const QUIET: ReadonlySet<StreamEvent['type']> = new Set<StreamEvent['type']>([
  'model_request',
  'api_retry',
  'model_substituted',
  'project_addons_off',
  'opencode_helpers_off',
  'context_usage',
  'session_status',
  'session_state_changed',
  'system_status',
  'prompt_suggestion',
  'error',
  'done',
]);

/** How a turn settles: its outcome and, when nobody read the message, why. */
export type SettledAs = [outcome: 'ok' | 'failed', reason?: TurnRefusal | typeof TURN_NO_ANSWER];

/** A turn's stream, watched for a refusal; see {@link watchNotStarted}. */
export interface WatchedTurn {
  /** The same events, in order. */
  stream: AsyncIterable<StreamEvent>;
  /** Whether the agent produced output, even if its turn later failed. */
  readonly started: boolean;
  /**
   * Whether the turn showed anything beyond request and session bookkeeping:
   * output, a tool call starting, a held card. Wider than {@link started}, so a
   * turn that did anything at all is never run again (DOR-4353).
   */
  readonly acted: boolean;
  /** Set when the turn threw: it settles `failed` too. */
  threw: boolean;
  /** How the turn settles, as `onSettled`'s arguments. */
  settledAs: () => SettledAs;
}

/**
 * Watch a turn's stream for a refusal, and say how the turn settles: `failed`
 * when it threw or the runtime refused it before the agent saw the message, and
 * `ok` with {@link TURN_NO_ANSWER} when it ended on an error with no agent output.
 *
 * @param source - The runtime's per-turn stream.
 * @param onStarted - Called once at the first agent output, never for a synthetic turn start.
 * @param onActed - Called once when {@link WatchedTurn.acted} turns true, before
 *   that event is yielded on, so whoever reads the stream after it already knows.
 */
export function watchNotStarted(
  source: AsyncIterable<StreamEvent>,
  onStarted?: () => void,
  onActed?: () => void
): WatchedTurn {
  let reason: TurnRefusal | undefined;
  let sawError = false;
  let sawOutput = false;
  let sawAction = false;
  async function* stream(): AsyncIterable<StreamEvent> {
    for await (const event of source) {
      reason ??= notStartedReason(event);
      if (!sawAction && !QUIET.has(event.type)) {
        sawAction = true;
        onActed?.();
      }
      if (event.type === 'error') sawError = true;
      if (!sawOutput && AGENT_OUTPUT.has(event.type)) {
        sawOutput = true;
        onStarted?.();
      }
      yield event;
    }
  }
  const watched: WatchedTurn = {
    stream: stream(),
    get started() {
      return sawOutput;
    },
    get acted() {
      return sawAction;
    },
    threw: false,
    settledAs: () => {
      if (reason !== undefined) return ['failed', reason];
      if (watched.threw) return ['failed'];
      return sawError && !sawOutput ? ['ok', TURN_NO_ANSWER] : ['ok'];
    },
  };
  return watched;
}

/** One failed turn for a previously accepted command whose revision is unavailable. */
export async function* installedCommandNotStarted(sessionId: string): AsyncGenerator<StreamEvent> {
  yield* turnNotStarted(sessionId, 'package-command-unavailable', PACKAGE_COMMAND_MESSAGE);
}
