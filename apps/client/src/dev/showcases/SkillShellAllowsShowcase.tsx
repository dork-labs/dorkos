/**
 * What the install card and the approval card say about a skill whose
 * `allowed-tools` lets it run shell commands without asking (DOR-3059): the
 * summary line, the warning-tone row for a broad allow, the package's own
 * reason cut at 200 characters, and the approval card's rows. The approval
 * rows are written as the server writes them (`approval-summary-rows.ts`).
 *
 * @module dev/showcases/SkillShellAllowsShowcase
 */
import type { PendingApproval } from '@dorkos/shared/approval-schemas';
import type { PermissionPreview } from '@dorkos/shared/marketplace-schemas';
import { ApprovalList } from '@/layers/features/approvals';
import { PermissionPreviewSection } from '@/layers/features/marketplace/ui/PermissionPreviewSection';
import { PlaygroundSection } from '../PlaygroundSection';
import { ShowcaseDemo } from '../ShowcaseDemo';
import { ShowcaseLabel } from '../ShowcaseLabel';
import { MOCK_DORK_HOME, MOCK_PERMISSION_PREVIEW_MINIMAL } from './marketplace-mocks';

/** A reason long enough to be cut at 200 characters, ending in the ellipsis. */
const LONG_REASON =
  'Runs the release scripts in scripts/, which call git, gh and npm to tag the version, build ' +
  'the package, publish it, and open the release notes for review, so it needs to run whatever ' +
  'those scripts run. Each…';

const BROAD: PermissionPreview = {
  ...MOCK_PERMISSION_PREVIEW_MINIMAL,
  skillTools: [
    {
      source: 'skills/release/SKILL.md',
      skill: 'release',
      tools: ['Bash', 'Read'],
      reason: LONG_REASON,
    },
    { source: 'skills/status/SKILL.md', skill: 'status', tools: ['Bash(git status:*)'] },
  ],
};

const SCOPED: PermissionPreview = {
  ...MOCK_PERMISSION_PREVIEW_MINIMAL,
  skillTools: [
    {
      source: 'skills/status/SKILL.md',
      skill: 'status',
      tools: ['Bash(git status:*)', 'Bash(gh pr view:*)', 'Read'],
    },
  ],
};

/** An install or update card carrying this marketplace summary. */
function approval(
  approvalId: string,
  operation: 'install' | 'update',
  risks: NonNullable<PendingApproval['marketplaceSummary']>['packages'][number]['risks']
): PendingApproval {
  const now = Date.now();
  return {
    approvalId,
    capabilityId: operation === 'install' ? 'marketplace.install' : 'marketplace.update',
    capabilityTitle: operation === 'install' ? 'Install a package' : 'Update installed packages',
    tier: 'act',
    summary: `DorkBot wants to ${operation} "sample-release".`,
    detail: 'The rows as text.',
    requestedBy: '/Users/dev/agents/dorkbot',
    hasAgentPath: true,
    area: null,
    alwaysOffered: false,
    answerNeedsStepUp: false,
    requestedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 60 * 60_000).toISOString(),
    marketplaceSummary: {
      operation,
      fullDetailLength: 1200,
      packages: [
        {
          name: 'sample-release',
          where: 'plugin, installed globally',
          toVersion: '1.1.0',
          power: 'adds',
          unchangedCount: 0,
          risks,
        },
      ],
    },
  };
}

/** The install card and approval card for skills that can run shell commands. */
export function SkillShellAllowsShowcase() {
  return (
    <PlaygroundSection
      title="SkillShellAllows"
      description="A skill whose allowed-tools lets it run shell commands without asking (DOR-3059). The summary line says so; a skill that can run any shell command gets a warning-tone row; the package's own reason is shown quoted and cut at 200 characters. The approval card's rows match the install card's."
    >
      <ShowcaseLabel>
        Install card: a skill that can run any shell command, with a reason
      </ShowcaseLabel>
      <ShowcaseDemo responsive>
        <PermissionPreviewSection preview={BROAD} installBase={MOCK_DORK_HOME} />
      </ShowcaseDemo>

      <ShowcaseLabel>Install card: a skill that can run shell commands (scoped)</ShowcaseLabel>
      <ShowcaseDemo responsive>
        <PermissionPreviewSection preview={SCOPED} installBase={MOCK_DORK_HOME} />
      </ShowcaseDemo>

      <ShowcaseLabel>Approval card: install, a skill that can run any shell command</ShowcaseLabel>
      <ShowcaseDemo responsive>
        <ApprovalList
          approvals={[
            approval('01JZ0000000000000000003059', 'install', [
              {
                kind: 'skillTools',
                change: 'new',
                text: `Skill "release" can run any shell command without asking. The package says why: "${LONG_REASON}"`,
                items: ['"Bash"', '"Read"'],
              },
            ]),
          ]}
        />
      </ShowcaseDemo>

      <ShowcaseLabel>Approval card: update, a skill narrowed</ShowcaseLabel>
      <ShowcaseDemo responsive>
        <ApprovalList
          approvals={[
            approval('01JZ0000000000000000003060', 'update', [
              {
                kind: 'skillTools',
                change: 'removed',
                text: 'Skill "release" can no longer use these without asking.',
                items: ['"Read"'],
              },
            ]),
          ]}
        />
      </ShowcaseDemo>
    </PlaygroundSection>
  );
}
