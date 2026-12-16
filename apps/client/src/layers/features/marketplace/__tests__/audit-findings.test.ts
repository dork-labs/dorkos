/**
 * How the app says what npm's audit found (DOR-2395): a short toast built from
 * the warning's first sentence, the info tone when the audit couldn't check,
 * the warning tone winning over both, and no literal backticks in plain text.
 */
import { describe, expect, it } from 'vitest';
import {
  NPM_AUDIT_FINDINGS_PREFIX,
  NPM_AUDIT_UNAVAILABLE_WARNING,
} from '@dorkos/shared/marketplace-schemas';
import { auditFindingParts, warningsToast } from '../lib/audit-findings';

const FINDING = `${NPM_AUDIT_FINDINGS_PREFIX} 7 of this package's libraries (2 critical, 3 high, 1 moderate, 1 low). Most serious: tar-mini (critical: "Arbitrary file write"). The package is installed. To see each problem and whether a fix exists, run \`npm audit --omit=dev\` in /p.`;
const NPM_FAILED =
  "DorkOS could not install this package's npm libraries because npm is not installed. Run `npm install --omit=dev` in /p to finish setting it up.";

describe('auditFindingParts', () => {
  it('splits a finding after its counts sentence', () => {
    expect(auditFindingParts(FINDING)).toEqual({
      headline: `${NPM_AUDIT_FINDINGS_PREFIX} 7 of this package's libraries (2 critical, 3 high, 1 moderate, 1 low).`,
      rest: 'Most serious: tar-mini (critical: "Arbitrary file write"). The package is installed. To see each problem and whether a fix exists, run `npm audit --omit=dev` in /p.',
    });
  });

  it('is null for anything that is not a finding', () => {
    expect(auditFindingParts(NPM_FAILED)).toBeNull();
    expect(auditFindingParts(NPM_AUDIT_UNAVAILABLE_WARNING)).toBeNull();
  });
});

describe('warningsToast', () => {
  it('is a plain success with nothing to say', () => {
    expect(warningsToast([])).toEqual({ tone: 'success', findings: false });
  });

  it('summarises a finding in its counts sentence and points at Installed: no path, no command', () => {
    const toast = warningsToast([FINDING]);
    expect(toast).toEqual({
      tone: 'warning',
      findings: true,
      description: `${NPM_AUDIT_FINDINGS_PREFIX} 7 of this package's libraries (2 critical, 3 high, 1 moderate, 1 low). Details are on its row in Installed.`,
    });
    expect(toast.description).not.toContain('/p');
    expect(toast.description).not.toContain('npm audit');
  });

  it('uses the neutral info tone when the audit could not check', () => {
    expect(warningsToast([NPM_AUDIT_UNAVAILABLE_WARNING])).toEqual({
      tone: 'info',
      findings: false,
      description: NPM_AUDIT_UNAVAILABLE_WARNING,
    });
  });

  it('lets findings win over the could-not-check line', () => {
    expect(warningsToast([NPM_AUDIT_UNAVAILABLE_WARNING, FINDING]).tone).toBe('warning');
  });

  it('drops backticks from other warnings, since a toast is plain text', () => {
    const toast = warningsToast([NPM_FAILED]);
    expect(toast.tone).toBe('success');
    expect(toast.description).toContain('Run npm install --omit=dev in /p');
    expect(toast.description).not.toContain('`');
  });
});
