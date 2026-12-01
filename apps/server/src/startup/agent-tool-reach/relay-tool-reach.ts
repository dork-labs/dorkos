/**
 * The live helpers the chat-connection tools reach in other domains, built
 * where the tool deps are built (`AgentToolDeps.relayReach`, C9b). Boot code
 * may import every domain; `services/relay/agent-tools/` does not, so it is
 * handed these.
 *
 * Each helper is read from its module at call time, as the tools' own imports
 * were, so a test that spies on one still sees the tools call it.
 *
 * @module startup/agent-tool-reach/relay-tool-reach
 */
import * as escalation from '../../services/core/capabilities/tool-call-escalation.js';
import * as agentModeEscalation from '../../services/tasks/agent-mode/agent-mode-escalation.js';
import * as creditsWork from '../../services/tasks/credits/credits-work.js';
import * as beatTurns from '../../services/heartbeats/beat-turns.js';
import * as relayChannel from '../../services/notifications/channels/relay.js';
import * as notificationService from '../../services/notifications/notification-service.js';
import * as sessionVisibility from '../../services/audit/session-visibility.js';
import * as bindingStepUp from '../../routes/relay-binding-step-up.js';
import * as activityActor from '../../services/activity/activity-actor.js';
import type { RelayToolReach } from '../../services/relay/agent-tools/relay-tool-reach.js';

/** The relay tools' reach, over this process's live services. */
export function createRelayToolReach(): RelayToolReach {
  return {
    escalatedGrantFor: (input) => escalation.escalatedGrantFor(input),
    gateCallerOf: (context) => agentModeEscalation.gateCallerOf(context),
    readOutside: (caller) => creditsWork.readOutside(caller),
    // The relay messaging and chat route tools (C9b).
    noteBeatBypass: (sessionId) => beatTurns.noteBeatBypass(sessionId),
    deliverOverRelay: (request, deps) => relayChannel.deliverOverRelay(request, deps),
    notifyAgentNote: (payload, delivered) =>
      void notificationService.notify('agent.note', payload, { delivered }),
    readableSessionIds: (reader, ids) => sessionVisibility.readableSessionIds(reader, ids),
    // The HTTP door's own rule, so both doors judge one create the same way.
    bindingCreateRaises: (body) => bindingStepUp.bindingCreateRaises(body),
    // The feed's three answers, from the call's verified identity (DOR-4978).
    activityActorOf: ({ identity, agentIdentityPresented }) =>
      identity || agentIdentityPresented
        ? activityActor.activityActorForIdentity(identity)
        : activityActor.personActivityActor(),
  };
}
