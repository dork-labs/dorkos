/**
 * What the queue chips show — the two pure decisions between the server's queue
 * and the rows a person sees (spec `persistent-session-runtime`, task 2.6).
 *
 * @module features/chat/lib/queue-chips
 */
import type {
  MessageDeliveryOutcome,
  QueuedMessage,
  QueuedWaitingOn,
} from '@dorkos/shared/schemas';
import type { SessionLifecycle } from '@dorkos/shared/session-stream';
import type { ControlCenterRow } from '@/layers/shared/model';

/**
 * The lifecycles in which a turn is genuinely open, so the messages behind it
 * are genuinely waiting.
 *
 * `blocked` counts: the turn is parked on a person (a permission ask, a
 * question), it has not ended, and the queue really is stuck behind it.
 */
const TURN_IS_OPEN: ReadonlySet<SessionLifecycle> = new Set<SessionLifecycle>([
  'streaming',
  'blocked',
]);

/**
 * The messages that are actually WAITING, out of everything the server has
 * queued for this session.
 *
 * The server puts every accepted message on the queue, including one it is
 * about to run immediately — the row only leaves when the turn actually starts.
 * That is right for the server (a message that has not started is a message
 * that can still be edited or taken back) and wrong to draw: an ordinary send
 * into an idle session would flash a "Queued (1)" panel for as long as the
 * runtime takes to start, which for a cold Claude Code process is seconds.
 *
 * So the head is drawn only while a turn is open to wait behind. With nothing
 * running, whatever is at the head is not waiting — it is on its way, and the
 * `queue_update` that follows its `turn_start` takes the row away for real.
 * Everything behind the head is waiting either way.
 *
 * @param queue - The session's queue, head first, as the server holds it.
 * @param lifecycle - The session's server-held lifecycle, or `undefined` before
 *   the first hydration (which is not a turn, so the head is on its way).
 * @param options - `agentPaused`: the session's agent is paused, so the server
 *   holds the head instead of starting it (DOR-4348).
 */
export function selectWaitingQueue(
  queue: QueuedMessage[],
  lifecycle: SessionLifecycle | undefined,
  options: { agentPaused?: boolean } = {}
): QueuedMessage[] {
  if (queue.length === 0) return queue;
  // A head held for the agent's background work, or for a free agent, is genuinely waiting, turn or
  // no turn (DOR-2065): it is the one row that says why the line is not moving.
  if (queue[0]!.waitingOn !== undefined) return queue;
  // A paused agent starts nothing, so its head is held, not on its way.
  if (options.agentPaused) return queue;
  return lifecycle && TURN_IS_OPEN.has(lifecycle) ? queue : queue.slice(1);
}

/** What a held row says, and what Switch now would cost. */
export interface QueueWaiting {
  /** Why the message is waiting, in one line. */
  line: string;
  /** What Switch now stops, for its tooltip; absent when nothing can be switched. */
  switchHint?: string;
  /** The limit a person can raise to end the wait, when that is what holds it. */
  limit?: ControlCenterRow;
}

/** `2 helpers`, `1 command`: a count with its noun. */
function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** What holds a message when nothing is running in the background. */
const HELD_FOR: Record<string, string> = {
  'delivery-owed': 'a helper’s report',
  'waiting-on-person': 'your answer',
  // A session timer the agent set (DOR-2717): it fires into this process.
  'timer-pending': 'a reminder the agent set',
};

/** What Switch now ends when nothing is running in the background. */
const SWITCH_STOPS: Record<string, string> = {
  'timer-pending': 'Switching now cancels the reminder.',
};

/**
 * Say why a queued message is held, and what Switch now would stop
 * (DOR-2065). Never names the machinery: no process, no restart, no pin. A
 * Monitor or unknown task is a "background job", never a "task", which is the
 * Tasks product's word.
 *
 * @param waitingOn - What the server says the message waits on.
 */
export function describeWaitingOn(waitingOn: QueuedWaitingOn): QueueWaiting {
  // Its own agent holds nothing here: only Remove, Stop or a higher limit ends this wait.
  if (waitingOn.reason === 'computer-busy') {
    return {
      line: 'Waiting for a free agent. Every agent on this computer is busy.',
      limit: 'claude-agents',
    };
  }
  const { agents, shells, other } = waitingOn.holding;
  const parts = [
    agents > 0 ? counted(agents, 'helper', 'helpers') : undefined,
    shells > 0 ? counted(shells, 'command', 'commands') : undefined,
    other > 0 ? counted(other, 'background job', 'background jobs') : undefined,
  ].filter((part): part is string => part !== undefined);
  const work =
    parts.length === 0
      ? undefined
      : parts.length === 1
        ? parts[0]!
        : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)!}`;
  const pins = waitingOn.pins;
  const change =
    pins.includes('cwd') && waitingOn.targetFolderName
      ? `moves to ${waitingOn.targetFolderName}`
      : pins.includes('agentIdentity')
        ? 'switches agents'
        : pins.includes('systemPromptAppend')
          ? 'loads new instructions'
          : 'applies new settings';
  const reason =
    work !== undefined
      ? `Held for ${work}.`
      : waitingOn.because !== undefined && HELD_FOR[waitingOn.because] !== undefined
        ? `Held for ${HELD_FOR[waitingOn.because]}.`
        : 'Held until the agent is free.';
  return {
    line: `${reason} Sending it ${change}.`,
    switchHint:
      work !== undefined
        ? `Switching now stops ${work}.`
        : ((waitingOn.because !== undefined ? SWITCH_STOPS[waitingOn.because] : undefined) ??
          'Switching now stops what the agent is doing.'),
  };
}

/** What each downgrade reason means, in words a chip can say. */
const DOWNGRADE_NOTICE: Record<
  NonNullable<MessageDeliveryOutcome['degradedBecause']>,
  string | null
> = {
  // "It ran immediately" is not a loss, and nobody needs telling about it.
  'session-idle': null,
  unsupported: 'Queued. This agent can’t take a message mid-task.',
  // Deliberately not "queued as your next message": it lands BEHIND whatever is
  // already waiting, and naming a position the chip cannot know would be a
  // second small lie in the sentence written to stop the first one.
  'not-steerable': 'Couldn’t cut in. It’s waiting in line.',
  // Quiet on purpose, like `session-idle` and for the same reason: nothing was
  // lost, and the person has ALREADY been told. A stage that folds joins no
  // queue — it has no row for a chip to hang on — and the transcript says
  // "Added context for the next reply" above the words themselves. A second
  // sentence here would be a duplicate at best, and at worst it would imply a
  // failure where the design simply chose the later of two honest routes.
  'not-stageable': null,
  'turn-owned-elsewhere': 'Couldn’t cut in: something else is running it. It’s waiting in line.',
  'pending-interaction': 'Queued. The agent needs your answer first.',
};

/**
 * What to say on a chip about a message that was not delivered the way it was
 * asked for, or `null` when there is nothing worth saying.
 *
 * Now that steer and stage have real mechanisms (P4), a downgrade is a live
 * event: a steer the runtime could not honour is queued instead, and the chip
 * owns up to it once — `unsupported`, `not-steerable`, `turn-owned-elsewhere`, and
 * `pending-interaction` each get one plain line. Two are deliberately quiet:
 * `session-idle`, because "it ran immediately" is not a loss anybody needs told,
 * and `not-stageable`, because a folded stage sits on no queue and the transcript
 * already shows what was added. Returns `null` for a clean delivery and for both
 * quiet cases alike.
 *
 * `not-steerable` is the reason `session-idle` used to swallow (DOR-1268): a
 * turn was running and could not be joined, so the message really did go to the
 * back of the line and staying quiet about it was a lie.
 *
 * @param outcome - The delivery receipt for a waiting message, if one was kept.
 */
export function queueDowngradeNotice(outcome: MessageDeliveryOutcome | undefined): string | null {
  if (!outcome?.degradedBecause) return null;
  return DOWNGRADE_NOTICE[outcome.degradedBecause];
}
