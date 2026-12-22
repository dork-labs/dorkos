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
import { notifyLandsWithOwnerAlone } from '../../../services/relay/notify-target.js';
import { senderIdentityOf } from '../../../services/relay/agent-tools/relay-message-tools.js';

/**
 * Register the hold, reading the relay lookups as they are when a call comes.
 *
 * @param read - The agent tools' dependencies, once they are wired.
 */
export function registerNotifyUserHold(read: () => AgentToolDeps | undefined): void {
  registerMarkedHoldByInput('relay_notify_user', 'messages', (input, caller) => {
    const deps = read();
    // Nothing to send through: the tool itself refuses, and sends nothing.
    if (!deps?.bindingStore || !deps.bindingRouter) return undefined;
    const { agentId } = senderIdentityOf(deps, caller.agentPath, undefined);
    if (!agentId) return undefined;
    const channel = (input as { channel?: unknown } | null)?.channel;
    const lands = notifyLandsWithOwnerAlone(agentId, {
      bindingStore: deps.bindingStore,
      bindingRouter: deps.bindingRouter,
      ...(deps.adapterManager ? { adapterManager: deps.adapterManager } : {}),
      ...(deps.bridgeStore ? { bridgeStore: deps.bridgeStore } : {}),
      ...(typeof channel === 'string' && channel ? { channel } : {}),
    });
    return lands ? undefined : 'messages';
  });
}
