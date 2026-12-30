/**
 * The person's notice for a watcher's wake that never reached its chat (spec
 * `one-wake-and-watchers` §5.4): its `wake_chat` effect passed `not_after`
 * before it could make its run. The chat is not woken to say so, since the
 * chat would be told by the very thing that could not be delivered; the
 * person is told once instead, naming the chat and the mini app.
 *
 * Written as a `notify_person` effect by the `wake_chat` handler's
 * `onExpired`, in the expiry's own transaction, keyed
 * `notify:wake-fire:<fireId>:expired`, so it is told once. The payload holds
 * references only; the app's name and the chat's are read when it is told.
 *
 * The same card tells of a watch that ended because its chat stays on the
 * computer its agent left (spec `space-computer-contract` §9, step W18): that
 * chat takes no turn. Written where the watch is ended (`wakes/wake-delivery.ts`)
 * and keyed by the watch, so many waiting updates raise one card.
 *
 * It tells, too, of any other run that ended for that reason
 * (`remote-runs/left-behind.ts`, W20): one card for each kind of start and each
 * stay of a chat, so a chat that keeps being woken raises one. An approval's
 * answer gets a card of its own, which says what became of it. So does a chat's
 * background work that a restart stopped and no turn could pick up again
 * (`recovery/lost-work.ts`): one card for each time work was lost.
 *
 * @module services/runs/effects/wake-not-delivered
 */
import { z } from 'zod';
import type { SessionStaysOn } from '@dorkos/shared/schemas';
import type { NotificationRegistryEntry } from '../../notifications/notification-registry.js';
import type { NewEffect } from './effect-store.js';
import { NOTIFY_PERSON_NOT_AFTER_MS } from './handlers/notify-person.js';

/** The notice kind's payload. */
export interface WakeNotDeliveredPayloads {
  /** A watcher's wake waited too long and never reached its chat. */
  'wake.expired': AppWakeNotDelivered | ChatLeftBehind | ApprovalLeftBehind | LostWorkGivenUp;
}

/** A mini app's wake that never reached its chat. */
interface AppWakeNotDelivered {
  /** The fire whose wake expired. */
  fireId: string;
  /** The chat it was for. */
  sessionId: string;
  /** What to call the chat in a sentence. */
  sessionLabel: string;
  /** The app, by id. */
  extensionId: string;
  /** Its manifest name, or its id when DorkOS no longer has it. */
  name: string;
  /** The watch that ended, when its chat stays on the computer its agent left. */
  watchId?: string;
  /** Where that chat stays, as far as it is still known. */
  staysOn?: SessionStaysOn;
}

/** What names one stay of a chat, for one kind of start. */
interface LeftBehindRef {
  /** The chat. */
  sessionId: string;
  /** What would have started its turn: a wake's source, or a run's origin. */
  what: string;
  /** The last run of the chat that began, or `none`. */
  lastTurn: string;
  /** Whether the chat stays on this home or on a computer linked to it. */
  where: 'home' | 'computer';
}

/** A turn that ended because its chat stays on the computer its agent left. */
interface ChatLeftBehind extends LeftBehindRef {
  /** What to call the chat in a sentence. */
  sessionLabel: string;
  /** Where that chat stays, as far as it is still known. */
  staysOn: SessionStaysOn;
}

/**
 * How an approval whose chat was never told of it ended. `unused` is a yes
 * that was spent unused as the chat's turn ended, the one ending that may say
 * nothing ran; `granted` is any other yes.
 */
const UntoldEndingSchema = z.enum(['unused', 'granted', 'denied', 'expired', 'renamed']);

/** See {@link UntoldEndingSchema}. */
export type UntoldEnding = z.infer<typeof UntoldEndingSchema>;

/** An approval's answer that never reached its chat, which stays on the computer its agent left. */
interface ApprovalLeftBehind {
  /** The chat that asked. */
  sessionId: string;
  /** What to call the chat in a sentence. */
  sessionLabel: string;
  /** The approval. */
  approvalId: string;
  /** The action's stored title, DorkOS copy; never its arguments. */
  title: string;
  /** How it ended. */
  ended: UntoldEnding;
}

/** Background work a restart stopped, which DorkOS no longer tries to pick up. */
interface LostWorkGivenUp {
  /** The chat that held the work. */
  sessionId: string;
  /** What to call the chat in a sentence. */
  sessionLabel: string;
  /** The key of the wake that was given up. */
  work: string;
}

/** The `notify_person` payload that carries it: references only (§6.1). */
export const WakeNotDeliveredPayloadSchema = z.strictObject({
  notice: z.literal('wake_expired'),
  fireId: z.string().min(1),
  sessionId: z.string().min(1),
  extensionId: z.string().min(1),
});

/** The payload of a watch that ended because its chat stays behind. */
export const WatchLeftBehindPayloadSchema = z.strictObject({
  notice: z.literal('watch_left_behind'),
  fireId: z.string().min(1),
  watchId: z.string().min(1),
  sessionId: z.string().min(1),
  extensionId: z.string().min(1),
});

/** The payload of a turn that ended because its chat stays behind. */
export const ChatLeftBehindPayloadSchema = z.strictObject({
  notice: z.literal('chat_left_behind'),
  sessionId: z.string().min(1),
  what: z.string().min(1),
  lastTurn: z.string().min(1),
  where: z.enum(['home', 'computer']),
});

/** The payload of an approval's answer whose chat stays behind. */
export const ApprovalLeftBehindPayloadSchema = z.strictObject({
  notice: z.literal('approval_left_behind'),
  sessionId: z.string().min(1),
  approvalId: z.string().min(1),
  // Kept here, for the approval's own row may be purged before the card is told.
  title: z.string().min(1),
  ended: UntoldEndingSchema,
});

/** The payload of lost background work that was given up. */
export const LostWorkGivenUpPayloadSchema = z.strictObject({
  notice: z.literal('lost_work_given_up'),
  sessionId: z.string().min(1),
  work: z.string().min(1),
});

/** That notice's key, and its row's dedupe key: one card for each time work was lost. */
function givenUpKey({ work }: { work: string }): string {
  return `notify:${work}:given_up`;
}

/** That notice's key, and its row's dedupe key: one card for each approval. */
function untoldAnswerKey({ approvalId }: { approvalId: string }): string {
  return `notify:approval:${approvalId}:left_behind`;
}

/** What each ending of an untold approval says, after its action's name. */
const UNTOLD: Readonly<Record<UntoldEnding, (action: string) => string>> = {
  unused: (action) => `${action} was allowed, but nothing ran. Start a new chat.`,
  granted: (action) => `${action} was allowed, but the chat couldn’t be told.`,
  denied: (action) => `${action} wasn’t allowed, but the chat couldn’t be told.`,
  expired: (action) => `Nobody answered ${action} in time. Start a new chat.`,
  renamed: (action) => `${action} changed, so its request ended. Start a new chat.`,
};

/** That notice's key, and its row's dedupe key: the chat, its stay and what would have started. */
function leftBehindKey({ sessionId, what, lastTurn }: Omit<LeftBehindRef, 'where'>): string {
  return `notify:chat:${sessionId}:left_behind:${what}:${lastTurn}`;
}

/** The notice's key, and its row's dedupe key: the watch's when it ended, else the fire's. */
function noticeKey({ fireId, watchId }: { fireId: string; watchId?: string }): string {
  return watchId === undefined
    ? `notify:wake-fire:${fireId}:expired`
    : `notify:wake-watch:${watchId}:left_behind`;
}

/** The card's body: why the update never reached its chat. */
function whyNotWoken(p: WakeNotDeliveredPayloads['wake.expired']): string {
  if ('ended' in p) return `Its agent moved. ${UNTOLD[p.ended](`“${p.title}”`)}`;
  if ('what' in p) {
    const place =
      p.where === 'home' ? 'your main computer' : (p.staysOn.computerName ?? 'another computer');
    return `Its agent moved, but the chat stays on ${place}. Start a new chat.`;
  }
  if ('work' in p) return 'A restart stopped its background work. Open the chat to carry on.';
  if (p.watchId !== undefined) {
    const computer = p.staysOn?.computerName ?? 'another computer';
    return `That chat stays on ${computer}, so its watch ended. Use a new chat.`;
  }
  return p.sessionLabel === 'A chat'
    ? 'Its update waited too long and was dropped.'
    : `Its update for ${p.sessionLabel} waited too long and was dropped.`;
}

/** The app as a sentence names it: "The Flow app" (as `extension.stopped` does). */
function theApp(name: string): string {
  return /\bapp$/i.test(name) ? `The ${name}` : `The ${name} app`;
}

/** The entry, spread into the registry's `ENTRIES`. */
export const WAKE_NOT_DELIVERED_ENTRIES: {
  'wake.expired': NotificationRegistryEntry<'wake.expired'>;
} = {
  'wake.expired': {
    kind: 'wake.expired',
    tier: 'notable',
    storage: 'event',
    subjectType: 'session',
    locate: (p) => ({ subjectId: p.sessionId, sessionId: p.sessionId }),
    title: (p) =>
      'extensionId' in p
        ? `${theApp(p.name)} couldn’t wake a chat`
        : `${p.sessionLabel} couldn’t carry on`,
    body: whyNotWoken,
    dedupeKey: (p) => {
      if ('ended' in p) return untoldAnswerKey(p);
      if ('what' in p) return leftBehindKey(p);
      return 'work' in p ? givenUpKey(p) : noticeKey(p);
    },
    relay: 'never',
  },
};

/**
 * The notice for one watcher fire whose wake expired with no run.
 *
 * @param fire - The fire, its chat and the app that fired it.
 * @param now - The clock, epoch ms.
 */
export function wakeNotDeliveredNotice(
  fire: { fireId: string; sessionId: string; extensionId: string },
  now: number
): NewEffect {
  return {
    kind: 'notify_person',
    key: noticeKey(fire),
    sessionId: fire.sessionId,
    payload: { notice: 'wake_expired', ...fire } satisfies z.infer<
      typeof WakeNotDeliveredPayloadSchema
    >,
    delivery: 'repeatable',
    notAfter: now + NOTIFY_PERSON_NOT_AFTER_MS,
  };
}

/**
 * The notice for one watch that ended because its chat stays on the computer
 * its agent left.
 *
 * @param watch - The watch, the update that found it so, its chat and its app.
 * @param now - The clock, epoch ms.
 */
export function watchLeftBehindNotice(
  watch: { fireId: string; watchId: string; sessionId: string; extensionId: string },
  now: number
): NewEffect {
  return {
    kind: 'notify_person',
    key: noticeKey(watch),
    sessionId: watch.sessionId,
    payload: { notice: 'watch_left_behind', ...watch } satisfies z.infer<
      typeof WatchLeftBehindPayloadSchema
    >,
    delivery: 'repeatable',
    notAfter: now + NOTIFY_PERSON_NOT_AFTER_MS,
  };
}

/**
 * The notice for a turn that ended because its chat stays on the computer its
 * agent left. One for each kind of start and each stay of the chat.
 *
 * @param chat - The chat, its stay, and what would have started its turn.
 * @param now - The clock, epoch ms.
 */
export function chatLeftBehindNotice(chat: LeftBehindRef, now: number): NewEffect {
  return {
    kind: 'notify_person',
    key: leftBehindKey(chat),
    sessionId: chat.sessionId,
    payload: { notice: 'chat_left_behind', ...chat } satisfies z.infer<
      typeof ChatLeftBehindPayloadSchema
    >,
    delivery: 'repeatable',
    notAfter: now + NOTIFY_PERSON_NOT_AFTER_MS,
  };
}

/**
 * The notice for background work a restart stopped, once DorkOS stops trying
 * to pick it up. One for each time a chat lost work.
 *
 * @param lost - The chat, and the key of the wake that was given up.
 * @param now - The clock, epoch ms.
 */
export function lostWorkGivenUpNotice(
  lost: { sessionId: string; work: string },
  now: number
): NewEffect {
  return {
    kind: 'notify_person',
    key: givenUpKey(lost),
    sessionId: lost.sessionId,
    payload: { notice: 'lost_work_given_up', ...lost } satisfies z.infer<
      typeof LostWorkGivenUpPayloadSchema
    >,
    delivery: 'repeatable',
    notAfter: now + NOTIFY_PERSON_NOT_AFTER_MS,
  };
}

/**
 * The notice for an approval's answer that never reached its chat, which stays
 * on the computer its agent left. One for each approval.
 *
 * @param answer - The chat, the approval, its action's title and how it ended.
 * @param now - The clock, epoch ms.
 */
export function approvalLeftBehindNotice(
  answer: Omit<z.infer<typeof ApprovalLeftBehindPayloadSchema>, 'notice'>,
  now: number
): NewEffect {
  return {
    kind: 'notify_person',
    key: untoldAnswerKey(answer),
    sessionId: answer.sessionId,
    payload: { notice: 'approval_left_behind', ...answer } satisfies z.infer<
      typeof ApprovalLeftBehindPayloadSchema
    >,
    delivery: 'repeatable',
    notAfter: now + NOTIFY_PERSON_NOT_AFTER_MS,
  };
}
