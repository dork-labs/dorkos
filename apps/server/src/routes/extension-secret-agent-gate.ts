/**
 * Who may set an extension's secret without the owner's confirm: an agent
 * DorkOS identified, on a turn that read nothing from outside the team
 * (DOR-1801). A marked turn, or an agent header DorkOS can't resolve, is
 * refused, the same rule a chat connection's typed secret follows (DOR-3858):
 * an outsider could otherwise swap an extension's key for one on an account
 * they control (Security S3 on DOR-4355 M3).
 *
 * @module routes/extension-secret-agent-gate
 */
import { env } from '../env.js';
import type { RequestFacts } from '../http/request-facts.js';
import { presentsAgentIdentity } from '../lib/http/agent-identity-header.js';
import { marksHold, recordMarkRefused } from '../services/core/turn-power/turn-marks.js';
import { markedTurnSecretRefusal } from '../services/relay/secrets/marked-turn-secret-gate.js';
import { keptMarksOf } from '../services/core/turn-power/outsider-turn.js';
import type { AgentSecretWrite } from '../services/core/capabilities/context/caller-facts.js';

/**
 * Whether an agent may enter an extension secret on this request (`http.callerFacts:
 * agentSecretWrite`): not from a marked turn, nor with an agent header DorkOS can't resolve. A
 * person, a signed-in account and an API key present no agent header, so they aren't this rule's
 * to judge. A marked turn's refusal is recorded.
 *
 * @param facts - The request's facts.
 */
export function agentSecretWriteOf(facts: RequestFacts): AgentSecretWrite {
  const identity = facts.agentIdentity;
  const unidentified = identity === undefined && presentsAgentIdentity(facts);
  if (identity === undefined && !unidentified) return 'allowed';
  // An HTTP agent call names no chat, so its marks are read through its verified agent folder.
  const turnMarked =
    identity !== undefined && marksHold(keptMarksOf(undefined, identity.agentPath));
  const refusal = markedTurnSecretRefusal({
    enabled: env.DORKOS_MARK_STRANGER_TURNS,
    writer: 'agent',
    turnMarked,
    unidentified,
    typedSecret: true,
  });
  if (!refusal) return 'allowed';
  if (!turnMarked) return 'unknown-agent';
  recordMarkRefused({ agentPath: identity.agentPath }, 'extensions.secret', 'secret');
  return 'marked-turn';
}
