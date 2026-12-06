/**
 * How the app says what npm's audit found in a package's libraries (DOR-2395).
 *
 * The server's warning is written in full for the agent that reads it and for
 * the installed record: counts, the most serious findings, and the command to
 * run. A toast only needs the first part, so it says the counts sentence and
 * points at the package's row in Installed, where the rest is shown. When the
 * audit couldn't check, the toast is neutral news (info), not a success; a
 * finding outranks both.
 *
 * @module features/marketplace/lib/audit-findings
 */
import {
  NPM_AUDIT_FINDINGS_PREFIX,
  NPM_AUDIT_UNAVAILABLE_WARNING,
} from '@dorkos/shared/marketplace-schemas';

/** What the toast says after a finding's counts sentence. */
export const AUDIT_TOAST_POINTER = 'Details are on its row in Installed.';

/** The tone a finished install's or update's toast takes. */
export type LandedTone = 'success' | 'info' | 'warning';

/** A finished install's or update's toast, from its warnings. */
export interface WarningsToast {
  /** `warning` for an audit finding, `info` when the audit couldn't check, else `success`. */
  tone: LandedTone;
  /** Whether any warning reports audit findings (so the toast can offer Installed). */
  findings: boolean;
  /** What the toast says under its title, as plain text; absent with nothing to say. */
  description?: string;
}

/**
 * True when any warning reports npm audit findings.
 *
 * @param warnings - An install result's warnings.
 */
export function hasAuditFinding(warnings: readonly string[] | undefined): boolean {
  return (warnings ?? []).some((warning) => warning.startsWith(NPM_AUDIT_FINDINGS_PREFIX));
}

/**
 * A finding split after its counts sentence, which carries no period of its
 * own until it ends: `headline` is that sentence, `rest` the named findings and
 * the remedy. `null` for any other warning.
 *
 * @param warning - One warning.
 */
export function auditFindingParts(warning: string): { headline: string; rest: string } | null {
  if (!warning.startsWith(NPM_AUDIT_FINDINGS_PREFIX)) return null;
  const end = warning.indexOf('. ');
  if (end === -1) return { headline: warning, rest: '' };
  return { headline: warning.slice(0, end + 1), rest: warning.slice(end + 2).trim() };
}

/** Text for a plain-text surface: the server marks commands with backticks. */
export function plainText(text: string): string {
  return text.replace(/`/g, '');
}

/**
 * The toast a finished install or update shows for its warnings: a finding as
 * its counts sentence plus {@link AUDIT_TOAST_POINTER} (no path, no command),
 * every other warning as plain text, and the tone they call for.
 *
 * @param warnings - The result's warnings.
 */
export function warningsToast(warnings: readonly string[] | undefined): WarningsToast {
  const list = warnings ?? [];
  const findings = hasAuditFinding(list);
  const tone: LandedTone = findings
    ? 'warning'
    : list.includes(NPM_AUDIT_UNAVAILABLE_WARNING)
      ? 'info'
      : 'success';
  const said = list.map((warning) => {
    const parts = auditFindingParts(warning);
    return parts ? `${parts.headline} ${AUDIT_TOAST_POINTER}` : plainText(warning);
  });
  return said.length > 0 ? { tone, findings, description: said.join(' ') } : { tone, findings };
}
