/**
 * What start-up hands the turn usage ledger's pieces (DOR-5015), in one place
 * so a test can run the real wiring: the meter's test for DorkOS's own tools,
 * the run record's Stop writes for a chat stop, and the outside-words check
 * the usage read refuses on.
 *
 * @module startup/steps/capability-wiring/turn-usage-wiring
 */
import { isDorkosTool } from '../../../services/record/audit/record-tool-use.js';
import {
  getRunRecord,
  recordStopReceipt,
  recordStopRequest,
  type StopRequestRef,
} from '../../../services/runs/index.js';
import { setTurnUsageOutsideWordsCheck } from '../../../services/runs/turn-usage/turn-usage-capability.js';
import {
  setChatStopRecord,
  type ChatStopRecord,
} from '../../../services/conversations/chat-messages/sending/recorded-stop.js';
import {
  recordMarkRefused,
  keptGateHolds,
} from '../../../services/core/turn-power/outsider-turn.js';
import { chatKeyOf } from '../../../services/session/turn-port/index.js';
import { setDorkosToolTest } from '../../../services/session/turn-port/usage/run-usage.js';

/**
 * A chat stop's writes on the run. Only a turn under way: a chat stop must not
 * cancel a run still starting, which the Stop button's own path handles with
 * its queue (DOR-5566).
 */
const CHAT_STOP_RECORD: ChatStopRecord = {
  request: (sessionId) => {
    const live = getRunRecord()?.store.liveRunOf(chatKeyOf(sessionId));
    if (live?.status !== 'started' && live?.status !== 'running') return undefined;
    return recordStopRequest(sessionId, { via: 'stop' });
  },
  receipt: (request, receipt) => recordStopReceipt(request as StopRequestRef | undefined, receipt),
};

/** Hand the turn usage pieces what they read from other domains. */
export function wireTurnUsage(): void {
  setDorkosToolTest(isDorkosTool);
  setChatStopRecord(CHAT_STOP_RECORD);
  // The check is asked only where a yes refuses the read, so a yes is that refusal's row (§5.3).
  setTurnUsageOutsideWordsCheck((sessionId, agentPath) => {
    // Spending: a gate the Outside text switch never lifts (D9).
    const marked = keptGateHolds(sessionId, agentPath);
    if (marked) recordMarkRefused({ sessionId, agentPath }, 'runs.turn_usage', 'turn-usage');
    return marked;
  });
}
