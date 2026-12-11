// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { InstallationUpdateCheck } from '@dorkos/shared/marketplace-schemas';
import { InstallationUpdateStatus } from '../ui/InstallationUpdateStatus';
import { UpdateButton } from '../ui/InstalledRowParts';
import { stillSkipped } from '../ui/InstalledPackagesView';

afterEach(cleanup);

/** An offered update from 1.2.0 to 1.3.0 that its marketplace marks as a security fix. */
const securityCheck: InstallationUpdateCheck = {
  packageName: 'reviewer',
  installedVersion: '1.2.0',
  latestVersion: '1.3.0',
  hasUpdate: true,
  marketplace: 'dorkos-community',
  status: 'update-available',
  installPath: '/p/reviewer',
  type: 'plugin',
  scope: 'global',
  securityFixes: [{ version: '1.3.0', summary: 'Fixes a hook.' }],
};

const offered = { kind: 'update-available' as const, check: securityCheck };

describe('the Installed row for a security fix (DOR-3069)', () => {
  it("says a security fix is one, with its marketplace's words quoted under it", () => {
    render(<InstallationUpdateStatus state={offered} />);

    expect(screen.getByText(/security fix: v1\.2\.0/i)).toHaveTextContent(
      /v1\.2\.0\s*→\s*to\s*v1\.3\.0/
    );
    expect(screen.getByText('dorkos-community says: “Fixes a hook.”')).toBeInTheDocument();
    expect(screen.queryByText(/update available/i)).toBeNull();
  });

  it('says an ordinary update is available, with no security line', () => {
    const { securityFixes: _, ...ordinary } = securityCheck;
    render(<InstallationUpdateStatus state={{ kind: 'update-available', check: ordinary }} />);

    expect(screen.getByText(/update available: v1\.2\.0/i)).toBeInTheDocument();
    expect(screen.queryByText(/security fix/i)).toBeNull();
  });

  it('marks a skipped security fix, and its button reads Update anyway', () => {
    render(
      <>
        <InstallationUpdateStatus state={offered} skippedFix="1.3.0" />
        <UpdateButton
          state={offered}
          label="Reviewer"
          onClick={() => {}}
          focusProps={{ onFocus: () => {}, onBlur: () => {} }}
          skipped
        />
      </>
    );

    expect(screen.getByText('Skipped security fix: v1.3.0')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Update Reviewer from v1.2.0 to v1.3.0' })
    ).toHaveTextContent('Update anyway');
  });

  it('treats a skip as stale once a newer fix is on offer', () => {
    // Purpose: review S4. The live check can see a new fix before the
    // background check does; it is news, never one the person turned down.
    const newer = {
      kind: 'update-available' as const,
      check: { ...securityCheck, securityFixes: [{ version: '1.2.5' }, { version: '1.3.0' }] },
    };

    expect(stillSkipped(offered, '1.3.0')).toBe('1.3.0');
    expect(stillSkipped(newer, '1.2.5')).toBeUndefined();
    expect(stillSkipped({ kind: 'checking' }, '1.3.0')).toBeUndefined();
    expect(stillSkipped(offered, undefined)).toBeUndefined();
  });
});
