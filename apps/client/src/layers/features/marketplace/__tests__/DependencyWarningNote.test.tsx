/**
 * How an Installed row shows a note about its npm libraries (DOR-2395): an
 * audit finding is amber only in its counts sentence, the rest muted, and a
 * command shows as code rather than in backticks; an install problem stays
 * amber in full.
 *
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { NPM_AUDIT_FINDINGS_PREFIX } from '@dorkos/shared/marketplace-schemas';
import { DependencyWarningNote } from '../ui/InstalledRowParts';

const FINDING = `${NPM_AUDIT_FINDINGS_PREFIX} 7 of this package's libraries (2 critical, 3 high, 1 moderate, 1 low). Most serious: tar-mini (critical: "Arbitrary file write"). The package is installed. To see each problem and whether a fix exists, run \`npm audit --omit=dev\` in /data/plugins/reviewer.`;

describe('DependencyWarningNote', () => {
  it('makes only the counts sentence of a finding amber, and shows the command as code', () => {
    render(<DependencyWarningNote warning={FINDING} />);

    const headline = screen.getByText(/^npm lists known security problems in 7/);
    expect(headline.closest('.text-status-warning-fg')).not.toBeNull();
    const rest = screen.getByText(/Most serious: tar-mini/);
    expect(rest.closest('.text-muted-foreground')).not.toBeNull();
    expect(rest.closest('.text-status-warning-fg')).toBeNull();
    expect(screen.getByText('npm audit --omit=dev').tagName).toBe('CODE');
    expect(rest.textContent).not.toContain('`');
  });

  it('keeps an install problem amber in full, with its command as code', () => {
    render(
      <DependencyWarningNote warning="DorkOS could not install this package's npm libraries because npm is not installed. Run `npm install --omit=dev` in /tmp/p to finish setting it up." />
    );

    const text = screen.getByText(/could not install this package's npm libraries/);
    expect(text.closest('.text-status-warning-fg')).not.toBeNull();
    expect(screen.getByText('npm install --omit=dev').tagName).toBe('CODE');
  });
});
