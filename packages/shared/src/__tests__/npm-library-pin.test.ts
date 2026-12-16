/**
 * DOR-2394: the one wording every surface uses for whether a package's npm
 * lockfile pins a library, and the inline form the install dialog and the CLI
 * install preview write.
 */
import { describe, expect, it } from 'vitest';
import {
  describeNpmLibrary,
  describeNpmLibraryInline,
  describeNpmLibraryPin,
  NPM_LIBRARY_RANGE_SHOWN_MAX,
} from '../marketplace-schemas.js';

describe('describeNpmLibraryPin', () => {
  const plain = (version: string) => version;

  it('names the pinned version, written the way the surface asks', () => {
    expect(describeNpmLibraryPin('4.3.7', plain)).toBe('pinned to 4.3.7 by the package');
    expect(describeNpmLibraryPin('4.3.7', (v) => `"${v}"`)).toBe(
      'pinned to "4.3.7" by the package'
    );
  });

  it('says npm picks one when nothing pins it, and nothing when nobody could tell', () => {
    expect(describeNpmLibraryPin(null, plain)).toBe(
      'not pinned: npm picks one in that range at install'
    );
    expect(describeNpmLibraryPin(undefined, plain)).toBeUndefined();
  });
});

describe('describeNpmLibraryInline', () => {
  it('adds no brackets when there is nothing to say', () => {
    expect(describeNpmLibraryInline({ name: 'zod', range: '^4.3.6' })).toBe('zod@^4.3.6');
    expect(describeNpmLibraryInline({ name: 'fsevents', range: '^2.3.3', optional: true })).toBe(
      'fsevents@^2.3.3 (optional)'
    );
  });

  it('puts the pin after optional, in the same brackets', () => {
    expect(
      describeNpmLibraryInline({ name: 'fsevents', range: '^2.3.3', optional: true, locked: null })
    ).toBe('fsevents@^2.3.3 (optional, not pinned: npm picks one in that range at install)');
  });

  it('caps a pinned version the way the cards do', () => {
    const long = '1'.repeat(NPM_LIBRARY_RANGE_SHOWN_MAX + 5);
    expect(describeNpmLibraryInline({ name: 'zod', range: '*', locked: long })).toBe(
      `zod@* (pinned to ${'1'.repeat(NPM_LIBRARY_RANGE_SHOWN_MAX)}… by the package)`
    );
  });
});

describe('describeNpmLibrary', () => {
  it('uses the same pin wording, quoted', () => {
    expect(describeNpmLibrary({ name: 'zod', range: '^4.3.6', locked: '4.3.7' })).toBe(
      '"zod" (version "^4.3.6", pinned to "4.3.7" by the package)'
    );
  });
});
