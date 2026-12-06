/**
 * DOR-2393: how an update's npm libraries compare with the installed copy's,
 * and when an installed copy's `package.json` can be trusted at all.
 */
import { describe, expect, it } from 'vitest';
import {
  compareNpmLibraries,
  vouchesForFile,
  type InstallIntegrity,
} from '../marketplace-schemas.js';

describe('compareNpmLibraries', () => {
  it('treats a moved version range as Changed', () => {
    const changes = compareNpmLibraries(
      [{ name: 'zod', range: '^4.1.0' }],
      [{ name: 'zod', range: '^4.0.0' }]
    );
    expect(changes.added).toEqual([]);
    expect(changes.changed).toEqual([
      { library: { name: 'zod', range: '^4.1.0' }, was: '^4.0.0', wasOptional: false },
    ]);
  });

  it.each([
    ['npm:evil@1.0.0'],
    ['git+https://example.com/zod.git'],
    ['github:attacker/zod'],
    ['https://example.com/zod.tgz'],
    ['file:../zod'],
    ['link:../zod'],
  ])('treats a move to or from %s as New, since it is not a version range', (spec) => {
    const to = compareNpmLibraries([{ name: 'zod', range: spec }], [{ name: 'zod', range: '^4' }]);
    expect(to.added).toEqual([{ name: 'zod', range: spec }]);
    const from = compareNpmLibraries(
      [{ name: 'zod', range: '^4' }],
      [{ name: 'zod', range: spec }]
    );
    expect(from.added).toEqual([{ name: 'zod', range: '^4' }]);
  });

  it('keeps the same non-range spec unchanged', () => {
    const lib = { name: 'zod', range: 'github:org/zod#v4' };
    expect(compareNpmLibraries([lib], [lib]).unchanged).toEqual([lib]);
  });

  it('treats a flip between required and optional as Changed', () => {
    const changes = compareNpmLibraries(
      [{ name: 'fsevents', range: '^2.3.0', optional: true }],
      [{ name: 'fsevents', range: '^2.3.0' }]
    );
    expect(changes.changed).toEqual([
      {
        library: { name: 'fsevents', range: '^2.3.0', optional: true },
        was: '^2.3.0',
        wasOptional: false,
      },
    ]);
  });
});

describe('vouchesForFile', () => {
  const clean: InstallIntegrity = { status: 'clean', customized: [] };

  it('vouches only for a clean install whose file is neither customized nor unproven', () => {
    expect(vouchesForFile(clean, 'package.json')).toBe(true);
    expect(vouchesForFile(undefined, 'package.json')).toBe(false);
    expect(
      vouchesForFile(
        { status: 'modified', changed: [], missing: [], added: [], customized: [] },
        'package.json'
      )
    ).toBe(false);
    expect(vouchesForFile({ status: 'clean', customized: ['package.json'] }, 'package.json')).toBe(
      false
    );
    expect(
      vouchesForFile(
        { status: 'clean', customized: [], unproven: { files: ['package.json'] } as never },
        'package.json'
      )
    ).toBe(false);
    expect(
      vouchesForFile({ status: 'clean', customized: [], truncated: true }, 'package.json')
    ).toBe(false);
  });
});
