/**
 * What npm's audit of a package's libraries looks like to a person (DOR-2395):
 * the install result's toast with findings (warning style), with many
 * findings, and when the audit could not check; and the Installed row that
 * keeps a finding.
 *
 * @module dev/showcases/MarketplaceAuditShowcases
 */
import type { QueryClient } from '@tanstack/react-query';
import { PlaygroundSection } from '../PlaygroundSection';
import { ShowcaseLabel } from '../ShowcaseLabel';
import { ShowcaseDemo } from '../ShowcaseDemo';
import { IsolatedQueryProvider } from './marketplace-query-provider';
import { Button } from '@/layers/shared/ui';
import { InstalledPackagesView } from '@/layers/features/marketplace';
import { landedToast } from '@/layers/features/marketplace/model/use-install-with-toast';
import { marketplaceKeys } from '@/layers/entities/marketplace';
import type { InstallResult } from '@dorkos/shared/marketplace-schemas';
import {
  AUDIT_MANY_FINDINGS,
  AUDIT_ONE_FINDING,
  AUDIT_UNAVAILABLE,
  MOCK_INSTALLED_WITH_FINDINGS,
} from './marketplace-audit-mocks';

/** Fire the toast an install with these warnings lands with, kept open for review. */
function showInstallResult(warnings: string[]) {
  const result = { warnings } as unknown as InstallResult;
  landedToast(result)('Installed Release Notes', {
    description: warnings.join(' '),
    duration: Infinity,
  });
}

/** The installed list with one package whose record keeps a finding. */
function seedFindings(qc: QueryClient) {
  qc.setQueryData(marketplaceKeys.installed(), MOCK_INSTALLED_WITH_FINDINGS);
  qc.setQueryData(marketplaceKeys.updates(), { checks: [] });
}

/** Install results and the Installed row with npm audit findings. */
export function MarketplaceAuditShowcase() {
  return (
    <PlaygroundSection
      title="Library security notes"
      description="What npm's audit found in a package's libraries: a warning on the install result (never a plain success), counted by severity with only critical and high named; one quiet line when it couldn't check; and the Installed row that keeps a finding until a reinstall."
    >
      <ShowcaseLabel>Install results (toasts stay open until dismissed)</ShowcaseLabel>
      <ShowcaseDemo>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => showInstallResult([AUDIT_ONE_FINDING])}>
            One finding
          </Button>
          <Button variant="outline" onClick={() => showInstallResult([AUDIT_MANY_FINDINGS])}>
            Many findings
          </Button>
          <Button variant="outline" onClick={() => showInstallResult([AUDIT_UNAVAILABLE])}>
            Couldn&apos;t check
          </Button>
        </div>
      </ShowcaseDemo>

      <ShowcaseLabel>Installed row with findings</ShowcaseLabel>
      <ShowcaseDemo>
        <IsolatedQueryProvider seed={seedFindings}>
          <InstalledPackagesView />
        </IsolatedQueryProvider>
      </ShowcaseDemo>
    </PlaygroundSection>
  );
}
