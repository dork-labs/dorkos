/**
 * One agent asking to move another to a different account (DOR-3591, DOR-5626):
 * the agent being moved named above the change with its folder, the agent asking on its own
 * line, and an account left to the default named by what it runs on now. The
 * text is what `agent-execution-tool.ts` and the approval sentence build.
 *
 * @module dev/showcases/AgentAccountCardShowcase
 */
import type { PendingApproval } from '@dorkos/shared/approval-schemas';
import { ApprovalList } from '@/layers/features/approvals';

/** Frozen at module load, so the countdown doesn't shift on every render. */
const LOADED_AT = Date.now();

const CARD: PendingApproval = {
  approvalId: '01JZ0000000000000000000091',
  capabilityId: 'operator.update_agent_execution',
  capabilityTitle: 'Change what an agent runs on',
  tier: 'destructive',
  area: 'agents',
  requestedBy: 'Atlas',
  hasAgentPath: true,
  alwaysOffered: false,
  answerNeedsStepUp: false,
  subject: {
    kind: 'agent',
    label: 'Scribe',
    id: '01KXQ3P7ADJY9DSXMZW1XGWCV7',
    place: '~/agents/scribe',
  },
  summary: '"Atlas" wants to run "Change what an agent runs on" with agent: "Scribe"',
  detail: 'Account: the default (Work) → Spare',
  requestedAt: new Date(LOADED_AT).toISOString(),
  expiresAt: new Date(LOADED_AT + 90 * 60_000).toISOString(),
};

/** The account card, as a person answers it. */
export function AgentAccountCardShowcase() {
  return <ApprovalList approvals={[CARD]} />;
}
