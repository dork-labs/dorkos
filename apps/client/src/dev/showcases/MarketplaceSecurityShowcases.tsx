/**
 * Showcases for security fixes on offer (DOR-3069): the Inbox's card, with its
 * skip asked in place, and the Installed rows that say a fix is one or that
 * the person skipped it. Each seeds its own `QueryClient`; nothing asks the
 * server.
 *
 * @module dev/showcases/MarketplaceSecurityShowcases
 */
import { useState } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type {
  InstallationUpdateCheck,
  SecurityUpdateNotice,
  UpdateNoticesView,
} from '@dorkos/shared/marketplace-schemas';
import { PlaygroundSection } from '../PlaygroundSection';
import { ShowcaseLabel } from '../ShowcaseLabel';
import { ShowcaseDemo } from '../ShowcaseDemo';
import { IsolatedQueryProvider } from './marketplace-query-provider';
import { MOCK_INSTALLED_FOR_UPDATES, MOCK_UPDATE_CHECKS } from './marketplace-mocks';

// The barrel first, then the leaves it does not carry.
import { InstalledPackagesView } from '@/layers/features/marketplace';
import { marketplaceKeys } from '@/layers/entities/marketplace';
import {
  keepEscInSkipConfirm,
  SecurityUpdateList,
} from '@/layers/widgets/inbox-bell/ui/SecurityUpdateList';
import {
  ResponsivePopover,
  ResponsivePopoverContent,
  ResponsivePopoverTitle,
  ResponsivePopoverTrigger,
} from '@/layers/shared/ui';

/** A 200-character summary, the most a marketplace may write. */
const LONG_SUMMARY =
  'Fixes a scheduled task that could read files outside the project it was installed in, ' +
  'including other agents’ notes, when its folder was a symbolic link that pointed somewhere else.';

/** A global install with a short summary. */
const GLOBAL_FIX: SecurityUpdateNotice = {
  installPath: '/Users/kai/.dork/agents/code-reviewer',
  packageName: 'code-reviewer',
  marketplace: 'dorkos-community',
  installedVersion: '1.4.2',
  latestVersion: '1.5.0',
  scope: 'global',
  securityFixes: [
    { version: '1.5.0', summary: 'Fixes a hook that could run outside the project.' },
  ],
};

/** A project install with long names and the longest summary. */
const PROJECT_FIX: SecurityUpdateNotice = {
  installPath: '/Users/kai/work/release-bot/.dork/plugins/flow',
  packageName: 'flow-release-orchestrator-for-monorepos',
  marketplace: 'dorkos-community',
  installedVersion: '0.7.2',
  latestVersion: '0.7.3',
  scope: 'agent-local',
  agentPath: '/Users/kai/work/release-bot',
  agentName: 'Release Bot for the Northwind payments monorepo',
  securityFixes: [{ version: '0.7.3', summary: LONG_SUMMARY.slice(0, 200) }],
};

/** The Installed view: the first row a security fix, the second one the person skipped. */
function seedSecurityRows(qc: QueryClient) {
  const [first, second, ...rest] = MOCK_UPDATE_CHECKS;
  const checks: InstallationUpdateCheck[] = [
    { ...first!, securityFixes: GLOBAL_FIX.securityFixes },
    { ...second!, securityFixes: [{ version: second!.latestVersion }] },
    ...rest,
  ];
  const notices: UpdateNoticesView = {
    mode: 'all',
    security: [GLOBAL_FIX],
    skipped: [
      {
        ...PROJECT_FIX,
        installPath: second!.installPath,
        packageName: second!.packageName,
        installedVersion: second!.installedVersion,
        latestVersion: second!.latestVersion,
        securityFixes: [{ version: second!.latestVersion }],
        skippedFix: second!.latestVersion,
      },
    ],
    behindCount: checks.filter((c) => c.status === 'update-available').length,
  };
  qc.setQueryData(marketplaceKeys.installed(), MOCK_INSTALLED_FOR_UPDATES);
  qc.setQueryData(marketplaceKeys.updates(), { checks });
  qc.setQueryData(marketplaceKeys.updateNotices(), notices);
}

/** The Inbox's security-fix card: global, in a project, and the longest copy. */
export function SecurityUpdateListShowcase() {
  return (
    <PlaygroundSection
      title="SecurityUpdateList"
      description="Needs you rows for security fixes on offer (DOR-3069). The marketplace’s summary is quoted as its words, plain text, cut on a word at 200 characters. Update… opens the Installed view’s own confirm; Skip this version asks again in place, with focus on Don’t skip."
    >
      <ShowcaseLabel>
        Global install, and an install in a project with the longest copy
      </ShowcaseLabel>
      <ShowcaseDemo>
        <IsolatedQueryProvider seed={() => {}}>
          <div className="max-w-sm">
            <SecurityUpdateList updates={[GLOBAL_FIX, PROJECT_FIX]} onUpdate={() => {}} />
          </div>
        </IsolatedQueryProvider>
      </ShowcaseDemo>

      <ShowcaseLabel>
        In the Inbox’s own sheet (open it at phone width to see the bars pin)
      </ShowcaseLabel>
      <ShowcaseDemo>
        <IsolatedQueryProvider seed={() => {}}>
          <InboxSheetDemo />
        </IsolatedQueryProvider>
      </ShowcaseDemo>
    </PlaygroundSection>
  );
}

/**
 * The same two cards inside the Inbox's own sheet: the responsive popover the
 * Inbox opens, a bottom sheet with one scrolling region on a phone. Its answer
 * bars pin to the sheet's bottom one card at a time.
 */
function InboxSheetDemo() {
  const [open, setOpen] = useState(false);
  return (
    <ResponsivePopover open={open} onOpenChange={setOpen}>
      <ResponsivePopoverTrigger asChild>
        <button
          type="button"
          className="bg-card hover:bg-accent rounded-md border px-4 py-2 text-sm font-medium"
        >
          Open in the Inbox sheet →
        </button>
      </ResponsivePopoverTrigger>
      <ResponsivePopoverContent
        align="end"
        side="bottom"
        className="w-[min(30rem,calc(100vw-1.5rem))]"
        onEscapeKeyDown={keepEscInSkipConfirm}
      >
        <ResponsivePopoverTitle>Inbox</ResponsivePopoverTitle>
        <h2 className="text-muted-foreground text-xs font-medium">Needs you</h2>
        <SecurityUpdateList updates={[GLOBAL_FIX, PROJECT_FIX]} onUpdate={() => setOpen(false)} />
      </ResponsivePopoverContent>
    </ResponsivePopover>
  );
}

/** The Installed view's security rows: a fix on offer, and one the person skipped. */
export function InstalledSecurityFixesShowcase() {
  return (
    <PlaygroundSection
      title="Installed security fixes"
      description="An update its marketplace marks as a security fix says so, with the marketplace’s summary under it. One the person skipped says so, and its button reads Update anyway (DOR-3069)."
    >
      <ShowcaseDemo>
        <IsolatedQueryProvider seed={seedSecurityRows}>
          <InstalledPackagesView />
        </IsolatedQueryProvider>
      </ShowcaseDemo>
    </PlaygroundSection>
  );
}
