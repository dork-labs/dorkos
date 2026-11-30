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
import type { RelayToolReach } from '../../services/relay/agent-tools/relay-tool-reach.js';

/** The chat-connection tools' reach, over this process's live services. */
export function createRelayToolReach(): RelayToolReach {
  return {
    escalatedGrantFor: (input) => escalation.escalatedGrantFor(input),
    gateCallerOf: (context) => agentModeEscalation.gateCallerOf(context),
    readOutside: (caller) => creditsWork.readOutside(caller),
  };
}
