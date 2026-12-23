/**
 * The hold a marked turn's `relay_notify_user` gets (spec `fewer-asks` §8.2.1): a message that
 * would land anywhere but the owner's own one-to-one chat (a group, a bridged chat, someone else,
 * a chat that cannot be shown to be the owner's) asks a person first, at every level, and is
 * refused when nobody can answer. The owner's own chat, and the owner's DorkOS DM when no chat
 * resolves, take it as before. No switch lifts it: an outside send is a kept gate.
 *
 * Wired here, where the relay lookups and the hold registry are both in reach.
 *
 * @module startup/steps/capability-wiring/notify-user-hold
 */
import type { AgentToolDeps } from '../../../services/core/agent-tool-kit/agent-tool-kit.js';
import { registerMarkedHoldByInput } from '../../../services/core/capabilities/pre-gate-refusals.js';
import {
  checkNotifyTarget,
  noteCheckedNotifyTarget,
  setNotifyTurnMarks,
} from '../../../services/relay/notify-target.js';
import {
  keptGateHolds,
  recordMarkRefused,
} from '../../../services/core/turn-power/outsider-turn.js';
import {
  noteCallTarget,
  notifyChatWords,
} from '../../../services/relay/agent-tools/notify-call-target.js';
import { senderIdentityOf } from '../../../services/relay/agent-tools/relay-message-tools.js';

/**
 * Register the hold, reading the relay lookups as they are when a call comes.
 *
 * @param read - The agent tools' dependencies, once they are wired.
 */
export function registerNotifyUserHold(read: () => AgentToolDeps | undefined): void {
  // The send refuses a marked call whose check is gone, so it reads the chat's mark too, as the
  // gate does for an outside send: a read the "Outside text" switch let through counts (D9).
  setNotifyTurnMarks({
    marked: (sessionId, agentPath) => keptGateHolds(sessionId, agentPath),
    refused: (sessionId) =>
      recordMarkRefused({ sessionId }, 'relay_notify_user', 'notify-target', 'refused'),
  });
  registerMarkedHoldByInput('relay_notify_user', 'messages', (input, caller) => {
    const deps = read();
    // Nothing to send through: the tool itself refuses, and sends nothing.
    if (!deps?.bindingStore || !deps.bindingRouter) return undefined;
    const { agentId } = senderIdentityOf(deps, caller.agentPath, undefined);
    if (!agentId) return undefined;
    const call = (input ?? {}) as { message?: unknown; channel?: unknown };
    const channel = call.channel;
    const target = checkNotifyTarget(agentId, {
      bindingStore: deps.bindingStore,
      bindingRouter: deps.bindingRouter,
      ...(deps.adapterManager ? { adapterManager: deps.adapterManager } : {}),
      ...(deps.bridgeStore ? { bridgeStore: deps.bridgeStore } : {}),
      ...(typeof channel === 'string' && channel ? { channel } : {}),
    });
    // The send goes only where this check found, or a person's yes covered (`notify-target.ts`).
    // With no chat to keep the check under, the send could not be held to it: ask instead.
    if (!caller.sessionId) return 'messages';
    const words = target && notifyChatWords(target, deps);
    noteCheckedNotifyTarget(caller.sessionId, call, target, words ?? undefined);
    noteCallTarget(call, target); // this call's own check, for its card and its send
    return target === null ? undefined : 'messages';
  });
}
