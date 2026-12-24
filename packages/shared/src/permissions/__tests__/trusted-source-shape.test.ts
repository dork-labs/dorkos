import { describe, expect, it } from 'vitest';
import { trustedSourceLabel, trustedSourcePlaceKey } from '../trusted-source-shape.js';

describe('local-path trusted sources', () => {
  it('keys and labels a folder the same with or without trailing slashes', () => {
    const bare = { kind: 'local-path', path: '/work/acme' } as const;
    const slashed = { kind: 'local-path', path: '/work/acme///' } as const;
    expect(trustedSourcePlaceKey(slashed)).toBe(trustedSourcePlaceKey(bare));
    expect(trustedSourceLabel(slashed)).toBe('The acme folder');
    expect(trustedSourcePlaceKey({ kind: 'local-path', path: '///' })).toBe(
      JSON.stringify(['local-path', '/'])
    );
    expect(trustedSourceLabel({ kind: 'local-path', path: '//' })).toBe(
      'A folder on this computer'
    );
  });

  it('cuts only trailing ASCII slashes, nothing else', () => {
    // [stored path, the path the key holds, the label]
    const cases: [string, string, string][] = [
      ['', '/', 'A folder on this computer'],
      ['/', '/', 'A folder on this computer'],
      ['/a/', '/a', 'The a folder'],
      ['/a/\n', '/a/\n', 'The \n folder'],
      ['/a/ ', '/a/ ', 'The   folder'],
      ['/a\\', '/a\\', 'The a\\ folder'],
      ['/a/∕', '/a/∕', 'The ∕ folder'],
      ['/a/／', '/a/／', 'The ／ folder'],
      ['/a/⁄', '/a/⁄', 'The ⁄ folder'],
      ['/a//b//', '/a//b', 'The b folder'],
    ];
    for (const [path, keyed, label] of cases) {
      const entry = { kind: 'local-path', path } as const;
      expect(trustedSourcePlaceKey(entry)).toBe(JSON.stringify(['local-path', keyed]));
      expect(trustedSourceLabel(entry)).toBe(label);
    }
  });

  it('handles a long run of slashes in linear time (CodeQL alerts #398, #399)', () => {
    const path = '/' + '/'.repeat(200_000) + 'x';
    const started = performance.now();
    expect(trustedSourcePlaceKey({ kind: 'local-path', path })).toBe(
      JSON.stringify(['local-path', path])
    );
    expect(trustedSourceLabel({ kind: 'local-path', path })).toBe('The x folder');
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
