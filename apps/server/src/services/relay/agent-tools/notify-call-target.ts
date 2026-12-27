/**
 * The chat one `relay_notify_user` call was checked against (spec `fewer-asks` §8.2.1), kept by
 * the call's own parsed input: the same object the hold checks, the approval names and the handler
 * runs, so it can never be another call's. The approval is bound to it
 * (`relay-message-capabilities.ts`), so a yes for one chat never fits a retry whose check found
 * another: that retry gets a fresh card. Gone with the call; nothing outlives it.
 *
 * @module services/relay/agent-tools/notify-call-target
 */
import type { CheckedNotifyTarget } from '../notify-target.js';

const checkedCalls = new WeakMap<object, CheckedNotifyTarget>();

/**
 * Keep the chat this call's check found, or forget it when the check found the owner alone.
 *
 * @param call - The call's parsed input.
 * @param target - The chat it was checked against, or `null` for the owner alone.
 */
export function noteCallTarget(call: object, target: CheckedNotifyTarget | null): void {
  if (target === null) checkedCalls.delete(call);
  else checkedCalls.set(call, target);
}

/**
 * The chat this exact call was checked against, when it was one: what a person's yes covers.
 *
 * @param call - The call's parsed input.
 */
export function checkedCallTarget(call: unknown): CheckedNotifyTarget | undefined {
  return typeof call === 'object' && call !== null ? checkedCalls.get(call) : undefined;
}

/** The lookups that name a checked chat: its binding's label, and its connection. */
export interface NotifyChatLookups {
  bindingStore?: {
    getAll(): ReadonlyArray<{ id: string; adapterId: string; chatId?: string; label?: string }>;
  };
  adapterManager?: {
    listAdapters(): ReadonlyArray<{ config: { id: string; type: string; label?: string } }>;
    getManifest?(type: string): { displayName: string } | undefined;
  };
}

/**
 * The words a card uses for a checked chat: its connection and its name ("Telegram: Team chat"),
 * or "a Telegram chat" when it has no name. Never an id: the approval keeps that, out of sight.
 *
 * A binding's label names the chat only when the binding is for that one chat. A binding that covers
 * every chat on its connection says so ("Telegram: one of the chats in “Team chat”"), so the card
 * never calls a chat by a name that belongs to them all.
 *
 * @param target - The chat a call was checked against.
 * @param deps - The bindings and connections it was found through.
 */
export function notifyChatWords(target: CheckedNotifyTarget, deps: NotifyChatLookups): string {
  const binding = deps.bindingStore?.getAll().find((one) => one.id === target.bindingId);
  const config = deps.adapterManager
    ?.listAdapters()
    .find((one) => one.config.id === binding?.adapterId)?.config;
  const kind =
    config && (deps.adapterManager?.getManifest?.(config.type)?.displayName ?? config.type);
  const connection = config?.label?.trim() || kind;
  const title = binding?.label?.trim();
  if (connection && title) {
    return binding?.chatId === target.chatId
      ? `${connection}: ${title}`
      : `${connection}: one of the chats in “${title}”`;
  }
  return kind ? `a ${kind} chat` : 'a connected chat';
}
