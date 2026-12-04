import { describe, expect, it } from 'vitest';
import { securityFixesFor } from '../update-security.js';

/** An update check from `installed` to `latest`. */
function offered(installed: string, latest: string) {
  return {
    status: 'update-available' as const,
    installedVersion: installed,
    latestVersion: latest,
  };
}

describe('securityFixesFor', () => {
  it('keeps releases above the installed version and up to the offered one, oldest first', () => {
    const releases = [
      { version: '2.0.0' },
      { version: '1.1.0' },
      { version: '1.0.0' },
      { version: '1.4.0' },
    ];

    expect(securityFixesFor(offered('1.0.0', '1.4.0'), releases)).toEqual([
      { version: '1.1.0' },
      { version: '1.4.0' },
    ]);
  });

  it('marks nothing on a check that offers no update', () => {
    // Purpose: a current or unknown check never carries a mark, whatever is listed.
    const releases = [{ version: '1.1.0' }];

    expect(securityFixesFor({ ...offered('1.0.0', '1.1.0'), status: 'current' }, releases)).toEqual(
      []
    );
    expect(securityFixesFor({ ...offered('1.0.0', ''), status: 'unknown' }, releases)).toEqual([]);
    expect(securityFixesFor(offered('1.0.0', '1.1.0'), undefined)).toEqual([]);
  });

  it('matches only the exact offered version when either side is not semver', () => {
    // Purpose: a commit-pinned install can't be ordered, so only an exact
    // match is a claim the marketplace actually made about this update.
    const sha = 'a'.repeat(40);
    const releases = [{ version: '1.2.0' }, { version: '1.3.0' }];

    expect(securityFixesFor(offered(sha, '1.3.0'), releases)).toEqual([{ version: '1.3.0' }]);
    expect(securityFixesFor(offered('1.0.0', 'b'.repeat(40)), releases)).toEqual([]);
  });

  it('lists a version once, keeping the first entry', () => {
    // Purpose: a duplicate later in the list can't rewrite the first summary.
    const releases = [
      { version: '1.1.0', summary: 'first' },
      { version: '1.1.0', summary: 'second' },
    ];

    expect(securityFixesFor(offered('1.0.0', '1.1.0'), releases)).toEqual([
      { version: '1.1.0', summary: 'first' },
    ]);
  });
});
