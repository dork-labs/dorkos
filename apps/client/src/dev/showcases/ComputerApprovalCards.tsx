import { ApprovalList } from '@/layers/features/approvals';
import type { PendingApproval } from '@dorkos/shared/approval-schemas';
import { ShowcaseLabel } from '../ShowcaseLabel';
import { ShowcaseDemo } from '../ShowcaseDemo';

/**
 * Cards a call from an agent computer raised (DOR-5711): the requester line
 * names the computer by the name this DorkOS keeps for it. The second name is
 * near the 64-character cap a record name has: at phone width it must cut at
 * the end rather than push the card wider, and the agent's name stays whole.
 */
export function ComputerApprovalCards({
  sample,
}: {
  sample: (overrides: Partial<PendingApproval>) => PendingApproval;
}) {
  return (
    <>
      <ShowcaseLabel>From an agent computer, by the name this DorkOS keeps for it</ShowcaseLabel>
      <ShowcaseDemo responsive>
        <div className="w-full max-w-xl">
          <ApprovalList
            approvals={[
              sample({ approvalId: '01JZ0000000000000000000044', requestedVia: 'Studio Mac' }),
              sample({
                approvalId: '01JZ0000000000000000000045',
                requestedVia: 'Basement build box in the back office, by the old laser printer',
              }),
            ]}
          />
        </div>
      </ShowcaseDemo>
    </>
  );
}
