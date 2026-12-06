/**
 * Whether an install's or update's warnings include what npm's audit found in
 * the package's libraries (DOR-2395). Such a result is shown in the warning
 * style rather than as a plain success: the package is installed, and some of
 * its libraries have known security problems.
 *
 * @module features/marketplace/lib/audit-findings
 */
import { NPM_AUDIT_FINDINGS_PREFIX } from '@dorkos/shared/marketplace-schemas';

/**
 * True when any warning reports npm audit findings.
 *
 * @param warnings - An install result's warnings.
 */
export function hasAuditFinding(warnings: readonly string[] | undefined): boolean {
  return (warnings ?? []).some((warning) => warning.startsWith(NPM_AUDIT_FINDINGS_PREFIX));
}
