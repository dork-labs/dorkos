/**
 * What start-up hands the turn usage ledger's pieces (DOR-5015), in one place
 * so a test can run the real wiring: the meter's test for DorkOS's own tools,
 * the turn port's stop for a chat stop, and the outside-words check the usage
 * read refuses on.
 *
 * @module startup/steps/capability-wiring/turn-usage-wiring
 */
import { isDorkosTool } from '../../../services/runtimes/shared/tools/record-tool-use.js';
import { stopChatTurn } from '../../../services/runs/intents/stop-chat-turn.js';
import { setChatStopper } from '../../../services/conversations/chat-messages/sending/recorded-stop.js';
import { setTurnUsageOutsideWordsCheck } from '../../../services/runs/turn-usage/turn-usage-capability.js';
import {
  recordMarkRefused,
  keptGateHolds,
} from '../../../services/core/turn-power/outsider-turn.js';
import { setDorkosToolTest } from '../../../services/session/turn-port/usage/run-usage.js';

/** Hand the turn usage pieces what they read from other domains. */
export function wireTurnUsage(): void {
  setDorkosToolTest(isDorkosTool);
  // A chat message's stop leaves a run still starting alone (DOR-5566).
  setChatStopper((sessionId, runtime) =>
    stopChatTurn(sessionId, { via: 'stop', underWayOnly: true }, runtime)
  );
  // The check is asked only where a yes refuses the read, so a yes is that refusal's row (§5.3).
  setTurnUsageOutsideWordsCheck((sessionId, agentPath) => {
    // Spending: a gate the Outside text switch never lifts (D9).
    const marked = keptGateHolds(sessionId, agentPath);
    if (marked) recordMarkRefused({ sessionId, agentPath }, 'runs.turn_usage', 'turn-usage');
    return marked;
  });
}
