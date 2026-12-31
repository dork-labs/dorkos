import { ApprovalList } from '@/layers/features/approvals';
import type {
  ApprovalAskLess,
  ApprovalMarkReason,
  PendingApproval,
} from '@dorkos/shared/approval-schemas';
import { ShowcaseLabel } from '../ShowcaseLabel';
import { ShowcaseDemo } from '../ShowcaseDemo';

/** What the turn read, with a host long enough to wrap on a phone with its end showing. */
const READS: ApprovalMarkReason[] = [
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
];

/** One of each other kind of reason. */
const OTHERS: ApprovalMarkReason[] = [
  { kind: 'other-chat' },
  { kind: 'outside-start' },
  { kind: 'team-write', why: 'synced' },
  { kind: 'unknown' },
  { kind: 'other' },
];

const OFF: ApprovalAskLess['offers'][number] = {
  kind: 'outside-text-off',
  agentId: 'sample-agent',
  agentName: 'dorkbot',
};

/** What a card may offer, by what was read: one place, an account to narrow, one site, several. */
const OFFERS: { markReason: ApprovalMarkReason; askLess: ApprovalAskLess }[] = [
  {
    markReason: { kind: 'reads', reads: [{ kind: 'app', app: 'Linear' }], more: 0 },
    askLess: {
      offers: [
        {
          kind: 'trust-place',
          entry: {
            kind: 'connection',
            connectionId: 'sample-linear',
            toolkit: 'linear',
            scope: { kind: 'team', value: '11111111-2222-4333-8444-555555555555' },
          },
          names: { app: 'Linear', account: 'Acme workspace', place: 'Engineering' },
        },
        OFF,
      ],
    },
  },
  {
    markReason: { kind: 'reads', reads: [{ kind: 'app', app: 'Linear' }], more: 0 },
    askLess: {
      offers: [
        { kind: 'trust-pick', connectionId: 'sample-linear', toolkit: 'linear', app: 'Linear' },
        OFF,
      ],
    },
  },
  {
    markReason: { kind: 'reads', reads: [{ kind: 'website', host: 'example.com' }], more: 0 },
    askLess: { offers: [{ kind: 'trust-settings' }, OFF] },
  },
  {
    markReason: READS[1]!,
    askLess: { offers: [{ kind: 'trust-settings' }] },
  },
  {
    markReason: { kind: 'reads', reads: [{ kind: 'app' }, { kind: 'app' }], more: 0 },
    askLess: { offers: [], onlyAtThisComputer: true },
  },
];

/**
 * Cards the turn's outside text raised, each saying why in one line (spec `fewer-asks` §8.4). The
 * line has no buttons: it only explains the card. The last list adds what each card may offer so
 * the next one isn't raised. Several lists, since one shows six cards at most.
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
            approvals={READS.map((markReason, index) =>
              sample({ approvalId: `01JZ000000000000000000007${index}`, markReason })
            )}
          />
        </div>
      </ShowcaseDemo>

      <ShowcaseLabel>Why it asks, for any other reason</ShowcaseLabel>
      <ShowcaseDemo responsive>
        <div className="w-full max-w-xl">
          <ApprovalList
            approvals={OTHERS.map((markReason, index) =>
              sample({ approvalId: `01JZ00000000000000000000A${index}`, markReason })
            )}
          />
        </div>
      </ShowcaseDemo>

      <ShowcaseLabel>Ask less next time</ShowcaseLabel>
      <ShowcaseDemo responsive>
        <div className="w-full max-w-xl">
          <ApprovalList
            approvals={OFFERS.map((offered, index) =>
              sample({ approvalId: `01JZ00000000000000000000B${index}`, ...offered })
            )}
          />
        </div>
      </ShowcaseDemo>

      <ShowcaseLabel>One Allow covers the rest of the agent’s turn</ShowcaseLabel>
      <ShowcaseDemo responsive>
        <div className="w-full max-w-3xl">
          <ApprovalList
            approvals={['Scout', undefined].map((requestedBy, index) =>
              sample({
                approvalId: `01JZ000000000000000000008${index}`,
                capabilityId: 'connectors.execute_write',
                capabilityTitle: 'Change something in a connected app',
                tier: 'act',
                area: null,
                alwaysOffered: false,
                requestedBy,
                summary: 'Update an issue in Linear',
                serviceAction: {
                  serviceId: 'linear',
                  serviceName: 'Linear',
                  accountLabel: 'Acme',
                  actionName: 'Update issue',
                  details: [{ label: 'Issue', value: 'GAR-12' }],
                },
                markReason: { kind: 'team-write', why: 'unplaced-chain' },
                coversTurn: true,
              })
            )}
          />
        </div>
      </ShowcaseDemo>
    </>
  );
}
