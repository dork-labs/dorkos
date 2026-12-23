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
