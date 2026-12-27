/**
 * @vitest-environment jsdom
 *
 * What a package page reads and links to, for each way an entry can name its
 * files. The updated date is in `updated-at.test.ts`.
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { GitSubdirSource, PluginSource } from '@dorkos/marketplace';

import { PackageHeader } from '../../ui/PackageHeader';
import { resolvePackageReadmeUrl } from '../fetch';

const subdir = (over: Partial<GitSubdirSource> = {}): PluginSource => ({
  source: 'git-subdir',
  url: 'https://github.com/dork-labs/marketplace',
  path: 'plugins/flow',
  ref: 'released',
  ...over,
});

/** The address behind the page's "Source" link, or `null` when there is none. */
function sourceLink(source: PluginSource): string | null {
  const { unmount } = render(<PackageHeader package={{ name: 'flow', source }} installCount={0} />);
  const href = screen.queryByRole('link', { name: 'Source' })?.getAttribute('href') ?? null;
  unmount();
  return href;
}

describe('a package in this marketplace, named by folder', () => {
  it('reads the README from main and shows no source link', () => {
    expect(resolvePackageReadmeUrl('./plugins/flow')).toBe(
      'https://raw.githubusercontent.com/dork-labs/marketplace/main/plugins/flow/README.md'
    );
    expect(sourceLink('./plugins/flow')).toBeNull();
  });
});

describe('a package named by repository, folder and branch', () => {
  it.each([
    ['its branch', subdir(), 'released/plugins/flow'],
    [
      'its commit before its branch',
      subdir({ sha: 'a'.repeat(40) }),
      `${'a'.repeat(40)}/plugins/flow`,
    ],
    ['the default branch when it names none', subdir({ ref: undefined }), 'HEAD/plugins/flow'],
    ['a branch with a slash', subdir({ ref: 'release/1.0' }), 'release/1.0/plugins/flow'],
    [
      'a .git address and a ./ folder',
      subdir({ url: 'https://github.com/dork-labs/marketplace.git', path: './plugins/flow/' }),
      'released/plugins/flow',
    ],
    [
      'odd characters, encoded',
      subdir({ ref: 'a?b#c', path: 'plugins/x y' }),
      'a%3Fb%23c/plugins/x%20y',
    ],
  ])('uses %s', (_, source, place) => {
    expect(resolvePackageReadmeUrl(source)).toBe(
      `https://raw.githubusercontent.com/dork-labs/marketplace/${place}/README.md`
    );
    expect(sourceLink(source)).toBe(`https://github.com/dork-labs/marketplace/tree/${place}`);
  });

  it.each([
    ['another host', { url: 'https://example.com/a/b' }],
    ['a host that only starts like GitHub', { url: 'https://github.com.example.com/a/b' }],
    ['GitHub as a sign-in name', { url: 'https://github.com@example.com/a/b' }],
    ['an ssh address', { url: 'git@github.com:a/b.git' }],
    ['a repository that climbs', { url: 'https://github.com/a/..' }],
    ['a branch that climbs', { ref: '../../other/repo/main' }],
    ['a folder that climbs', { path: '../other' }],
    ['an empty branch', { ref: '' }],
    ['a branch that is only a slash', { ref: '/' }],
    ['a malformed branch', { ref: '\ud800' }],
    ['a malformed folder', { path: 'plugins/\ud800' }],
  ])('fetches no README for %s, and links only to its own address', (_, over) => {
    const source = subdir(over);
    expect(resolvePackageReadmeUrl(source)).toBeNull();
    expect(sourceLink(source)).toBe(
      ('url' in over ? over.url : 'https://github.com/dork-labs/marketplace').replace(/\.git$/, '')
    );
  });
});
