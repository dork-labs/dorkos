/**
 * Mock install results and an installed package carrying what npm's audit
 * found in a package's libraries (DOR-2395), in the server's exact wording.
 * Synthetic names and advisories only.
 *
 * @module dev/showcases/marketplace-audit-mocks
 */
import type { InstalledPackage } from '@dorkos/shared/marketplace-schemas';

const INSTALL_PATH = '/Users/kai/.dork/plugins/release-notes';

/** The remedy every findings warning ends with. */
const REMEDY = `The package is installed. To see each problem and whether a fix exists, run \`npm audit --omit=dev\` in ${INSTALL_PATH}.`;

/** One library with a known problem. */
export const AUDIT_ONE_FINDING = `npm lists known security problems in 1 of this package's libraries (1 high). Most serious: yaml-lite (high: "Uncontrolled resource consumption when parsing nested aliases"). ${REMEDY}`;

/** Several: three named, the rest counted, so "and N more" shows. */
export const AUDIT_MANY_FINDINGS = `npm lists known security problems in 7 of this package's libraries (2 critical, 3 high, 1 moderate, 1 low). Most serious: tar-mini (critical: "Arbitrary file write through crafted archive paths"), shell-quote-lite (critical: "Command injection through unescaped operators"), url-tidy (high: "Open redirect when parsing protocol-relative URLs"), and 2 more. ${REMEDY}`;

/** The audit could not answer: one quiet line, on the result only. */
export const AUDIT_UNAVAILABLE = "Couldn't check this package's libraries for known problems.";

/** An installed package whose record keeps a finding. */
export const MOCK_INSTALLED_WITH_FINDINGS: InstalledPackage[] = [
  {
    name: 'release-notes',
    version: '2.1.0',
    type: 'plugin',
    scope: 'global',
    installPath: INSTALL_PATH,
    installedFrom: 'dorkos-community',
    installedAt: '2026-12-06T09:00:00Z',
    dependencyWarnings: [AUDIT_MANY_FINDINGS],
  },
];
