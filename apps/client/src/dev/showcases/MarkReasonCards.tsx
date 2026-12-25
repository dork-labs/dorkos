import { ApprovalList } from '@/layers/features/approvals';
import type { ApprovalMarkReason, PendingApproval } from '@dorkos/shared/approval-schemas';
import { ShowcaseLabel } from '../ShowcaseLabel';
import { ShowcaseDemo } from '../ShowcaseDemo';

/** One of each kind of reason, and a host long enough to wrap on a phone with its end showing. */
const REASONS: ApprovalMarkReason[] = [
  { kind: 'reads', reads: [{ kind: 'app', app: 'Linear' }], more: 0 },
  {
    kind: 'reads',
    reads: [
      { kind: 'code-host', host: 'github.com', repo: 'acme/app' },
      { kind: 'mcp-server', server: 'docs' },
      { kind: 'folder' },
    ],
    more: 1,
  },
  {
    kind: 'reads',
    reads: [{ kind: 'website', host: 'a-very-long-name-for-one-site.staging.eu.example.com' }],
    more: 0,
  },
  { kind: 'other-chat' },
  { kind: 'outside-start' },
  { kind: 'team-write', why: 'synced' },
  { kind: 'unknown' },
];

/**
 * Cards the turn's outside text raised, each saying why in one line (spec `fewer-asks` §8.4). The
 * line has no buttons: it only explains the card.
 */
export function MarkReasonCards({
  sample,
}: {
  sample: (overrides: Partial<PendingApproval>) => PendingApproval;
}) {
  return (
    <>
      <ShowcaseLabel>Why it asks, after the agent read outside text</ShowcaseLabel>
      <ShowcaseDemo responsive>
        <div className="w-full max-w-xl">
          <ApprovalList
            approvals={REASONS.map((markReason, index) =>
              sample({ approvalId: `01JZ000000000000000000007${index}`, markReason })
            )}
          />
        </div>
      </ShowcaseDemo>
    </>
  );
}
