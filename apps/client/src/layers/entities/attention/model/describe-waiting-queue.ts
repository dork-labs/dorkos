/**
 * The one sentence that says what is waiting on a person.
 *
 * Two surfaces say it: the Inbox popover's "Needs you" summary and the Pulse
 * panel's "Needs attention" section. Both read the same queue
 * ({@link useWaitingQueue}), so both say the same words about it — a sentence
 * kept in each widget is two places for a new kind to be named in one and
 * forgotten in the other (DOR-2578).
 *
 * @module entities/attention/model/describe-waiting-queue
 */
import { listWaitingKinds } from '@/layers/shared/lib';
import type { WaitingQueueState } from './use-waiting-queue';

/** The five queues {@link describeWaitingQueue} counts — any slice of {@link WaitingQueueState}. */
export type WaitingQueueCounts = Pick<
  WaitingQueueState,
  'approvals' | 'schedules' | 'asks' | 'extensionApprovals' | 'extensionDecisions'
> &
  Partial<
    Pick<
      WaitingQueueState,
      | 'pausedConnections'
      | 'browserHandoffId'
      | 'failingSchedules'
      | 'securityUpdates'
      | 'ownerMadeQuestion'
      | 'ownerMadeMoved'
    >
  >;

/** The sentence for an open Agent browser handoff, added to whatever else is waiting. */
export const BROWSER_HANDOFF_WAITING = 'A site wants a person to continue.';

/** The one-time "Which of these agents did you make?" question, as one waiting item (spec `fewer-asks`). */
export const OWNER_MADE_WAITING = 'Which agents did you make?';

/**
 * Marked agents that moved, as one waiting item: the Inbox row's own title
 * (`features/permissions`' owner-made copy), as a sentence. Empty when none moved.
 *
 * @param moved - The marked agents that moved.
 */
export function ownerMadeMovedWaiting(moved: readonly { name: string }[] = []): string {
  if (moved.length === 0) return '';
  return moved.length === 1
    ? `${moved[0]!.name} moved, so your mark stopped counting.`
    : `${moved.length} agents moved, so your marks stopped counting.`;
}

/**
 * The mini apps waiting on a person, by what they wait for: a new one to be
 * turned on, a changed one (an edit or an update) for an OK, or one that
 * keeps running while new places wait (DOR-4282). One app is named.
 *
 * @param waiting - The mini apps waiting, at least one.
 */
function describeWaitingMiniApps(waiting: WaitingQueueCounts['extensionApprovals']): string {
  const placesOnly = waiting.filter((app) => app.placesOnly).length;
  if (placesOnly === waiting.length) {
    return placesOnly === 1
      ? `${waiting[0]!.name} wants new places. It keeps working meanwhile.`
      : `${placesOnly} mini apps want to show in new places. They keep working meanwhile.`;
  }
  if (placesOnly > 0) {
    return `${waiting.length} mini apps are waiting for your OK. Some won't run until you decide.`;
  }
  const changed = waiting.filter((app) => app.changedFiles || app.updatedFrom).length;
  if (waiting.length === 1) {
    const name = waiting[0]!.name;
    const first =
      changed === 1
        ? `${name} changed and is waiting for your OK.`
        : `${name} is waiting to be turned on.`;
    return `${first} It won't run until you decide.`;
  }
  const count = waiting.length;
  const first =
    changed === 0
      ? `${count} mini apps are waiting to be turned on.`
      : changed === count
        ? `${count} mini apps changed and are waiting for your OK.`
        : `${count} mini apps are waiting for your OK.`;
  return `${first} They won't run until you decide.`;
}

/**
 * Say what is waiting, one kind in its own words or every kind present by name.
 *
 * **It does not call everything by the same noun.** A capability approval, a
 * parked schedule, a prompt an agent is parked on, an extension waiting to be
 * turned on and a decision an extension asked about are five different objects,
 * and none stands in for another. When the queue is only one kind the sentence
 * says so in that kind's own words; when it is mixed it names every kind that is
 * actually present.
 *
 * Answers `''` for an empty queue — a caller that has nothing waiting should be
 * saying something else (an all-clear, or "Answered."), not counting nothing.
 *
 * @param queue - The waiting queues, at full per-item granularity.
 */
export function describeWaitingQueue(queue: WaitingQueueCounts): string {
  const others = describeOtherWaiting(queue);
  const failures = queue.failingSchedules?.length ?? 0;
  const fixes = queue.securityUpdates?.length ?? 0;
  const combined = [
    others,
    failures === 0
      ? ''
      : failures === 1
        ? '1 schedule needs attention.'
        : `${failures} schedules need attention.`,
    fixes === 0
      ? ''
      : fixes === 1
        ? '1 security fix is ready to install.'
        : `${fixes} security fixes are ready to install.`,
  ]
    .filter(Boolean)
    .join(' ');
  const withQuestion = withOwnerMade(combined, queue.ownerMadeQuestion, queue.ownerMadeMoved);
  if (!queue.browserHandoffId) return withQuestion;
  // Alone, the card right under this line already says it.
  return withQuestion ? `${withQuestion} ${BROWSER_HANDOFF_WAITING}` : '';
}

/**
 * Add the owner-made question and the moved notice to the sentence. Alone, they
 * add nothing: the rows right under the line already say them.
 */
function withOwnerMade(
  combined: string,
  open = false,
  moved: WaitingQueueCounts['ownerMadeMoved'] = []
): string {
  if (!combined) return combined;
  return [combined, open ? OWNER_MADE_WAITING : '', ownerMadeMovedWaiting(moved)]
    .filter(Boolean)
    .join(' ');
}

function describeOtherWaiting(queue: WaitingQueueCounts): string {
  const approvals = queue.approvals.length;
  const schedules = queue.schedules.length;
  const asks = queue.asks.length;
  const extensions = queue.extensionApprovals.length;
  const decisions = queue.extensionDecisions.length;
  const paused = queue.pausedConnections?.length ?? 0;

  if (paused > 0) {
    if (approvals + schedules + asks + extensions + decisions === 0) {
      return paused === 1
        ? '1 connection is paused until you confirm what it sends.'
        : `${paused} connections are paused until you confirm what they send.`;
    }
    return `${listWaitingKinds(asks, approvals, schedules, extensions, decisions, paused)} are waiting on you.`;
  }
  if (approvals + schedules + asks + extensions + decisions === 0) return '';
  if (approvals === 0 && schedules === 0 && asks === 0 && extensions === 0 && decisions > 0) {
    const subject = decisions === 1 ? '1 decision is' : `${decisions} decisions are`;
    return `${subject} waiting on you.`;
  }
  if (decisions > 0) {
    return `${listWaitingKinds(asks, approvals, schedules, extensions, decisions)} are waiting on you.`;
  }
  if (approvals === 0 && schedules === 0 && asks === 0 && extensions > 0) {
    return describeWaitingMiniApps(queue.extensionApprovals);
  }
  if (extensions > 0) {
    return `${listWaitingKinds(asks, approvals, schedules, extensions)} are waiting on you. Nothing runs until you decide.`;
  }
  if (schedules === 0 && asks === 0 && approvals > 0) {
    const subject = approvals === 1 ? '1 request is' : `${approvals} requests are`;
    return `${subject} waiting for your approval. Nothing runs until you decide.`;
  }
  if (approvals === 0 && asks === 0 && schedules > 0) {
    const subject = schedules === 1 ? '1 schedule wants' : `${schedules} schedules want`;
    return `${subject} your approval. Nothing runs until you decide.`;
  }
  if (approvals === 0 && schedules === 0 && asks > 0) {
    // One prompt is one question, however many agents raised them — the same
    // noun the bell's pill and the mixed sentence below use.
    const subject = asks === 1 ? '1 question is' : `${asks} questions are`;
    return `${subject} waiting on your answer. Nothing carries on until you answer.`;
  }
  return `${listWaitingKinds(asks, approvals, schedules)} are waiting on you. Nothing runs until you decide.`;
}
