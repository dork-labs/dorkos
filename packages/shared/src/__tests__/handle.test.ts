import { describe, it, expect } from 'vitest';
import {
  HANDLE_MAX_LENGTH,
  HANDLE_PATTERN,
  deriveHandle,
  deriveQualifiedHandle,
  normalizeHandle,
  validateHandle,
} from '../handle.js';

/**
 * The mention grammar, copied here ON PURPOSE rather than imported.
 *
 * `MENTION_PATTERN` lives in the server (`services/rooms/mentions.ts`), which
 * `@dorkos/shared` may not import — it is the layer below. The round-trip
 * assertion below is the one that makes the handle grammar and the resolver one
 * system, so it has to be asserted from here as well as from the server side,
 * and a copy that drifts fails loudly the moment either literal changes.
 */
const MENTION_PATTERN = /@([A-Za-z0-9][A-Za-z0-9_.-]*)/g;

const LEGAL = [
  'ab',
  'ana',
  'mio-clicker-pm',
  'bella-codebase-2',
  'art-blocks-analytics',
  'a_b',
  'a.b',
  '1ab',
  '144x.co',
  '144mono',
  'next_starter',
  'daltonpryce.example',
  'a'.repeat(HANDLE_MAX_LENGTH),
];

const ILLEGAL: readonly [string, string][] = [
  ['', 'the empty string'],
  ['a', 'one character'],
  ['a'.repeat(HANDLE_MAX_LENGTH + 1), '33 characters'],
  ['Ana', 'an uppercase letter'],
  ['.ana', 'a leading dot'],
  ['-ana', 'a leading hyphen'],
  ['_ana', 'a leading underscore'],
  ['ana.', 'a trailing dot'],
  ['ana-', 'a trailing hyphen'],
  ['ana_', 'a trailing underscore'],
  ['a..b', 'consecutive dots'],
  ['ana bo', 'a space'],
  ['аna', 'a Cyrillic a'],
  ['ａna', 'a fullwidth a'],
  ['an​а', 'an embedded zero-width space'],
  ['ana@bo', 'an at sign'],
  ['ana/bo', 'a slash'],
];

describe('HANDLE_PATTERN', () => {
  it.each(LEGAL)('accepts %s', (handle) => {
    expect(HANDLE_PATTERN.test(handle)).toBe(true);
  });

  it.each(ILLEGAL)('rejects %s (%s)', (handle) => {
    expect(HANDLE_PATTERN.test(handle)).toBe(false);
  });
});

/**
 * The assertion that makes the grammar and the resolver one system: everything
 * this charset can spell survives being written after an `@` and read back.
 */
describe('every legal handle round-trips the mention grammar', () => {
  it.each(LEGAL)('%s is captured whole from @handle', (handle) => {
    const matches = [...`@${handle}`.matchAll(MENTION_PATTERN)];
    expect(matches).toHaveLength(1);
    expect(matches[0]![1]).toBe(handle);
  });
});

describe('normalizeHandle', () => {
  it('lowercases and trims', () => {
    expect(normalizeHandle('  Ana  ')).toBe('ana');
  });

  it('drops the sigil a person will type, because that is how a handle is read', () => {
    expect(normalizeHandle('@ana')).toBe('ana');
    expect(normalizeHandle('  @Ana  ')).toBe('ana');
    expect(normalizeHandle('@')).toBeUndefined();
  });
});

describe('validateHandle', () => {
  it.each(LEGAL)('accepts %s', (handle) => {
    expect(validateHandle(handle)).toEqual({ valid: true });
  });

  it.each(ILLEGAL)('rejects %s (%s) with a reason', (handle) => {
    const result = validateHandle(handle);
    expect(result.valid).toBe(false);
    expect(result.error).toBeTruthy();
  });
});

describe('deriveHandle', () => {
  const none = new Set<string>();

  it.each([
    ['dopel', 'dopel'],
    ['mio-clicker-pm', 'mio-clicker-pm'],
    ['mio-click-code', 'mio-click-code'],
    ['LifeOS', 'lifeos'],
    ['144mono', '144mono'],
    ['144x.co', '144x.co'],
    ['daltonpryce.example', 'daltonpryce.example'],
    ['next_starter', 'next_starter'],
    ['temp-assetops-aced-iframe', 'temp-assetops-aced-iframe'],
  ])('preserves the address %s already answers to', (name, expected) => {
    expect(deriveHandle(name, none)).toBe(expected);
  });

  it.each([
    ['Art Blocks Analytics', 'art-blocks-analytics'],
    ['Bella Codebase', 'bella-codebase'],
    ['DorkOS Marketplace', 'dorkos-marketplace'],
    ['Mio Clicker PM', 'mio-clicker-pm'],
    ['Ana Reyes', 'ana-reyes'],
  ])('slugifies the spaced name %s', (name, expected) => {
    expect(deriveHandle(name, none)).toBe(expected);
  });

  it('gives nothing when the name cannot spell a legal handle', () => {
    expect(deriveHandle('日本語', none)).toBeUndefined();
    expect(deriveHandle('', none)).toBeUndefined();
    expect(deriveHandle('.', none)).toBeUndefined();
    // One character is legal input and an illegal handle: 2 is the floor.
    expect(deriveHandle('x', none)).toBeUndefined();
  });

  it('de-collides with a decimal counter, not random digits', () => {
    expect(deriveHandle('Bella Codebase', new Set(['bella-codebase']))).toBe('bella-codebase-2');
    expect(deriveHandle('Bella Codebase', new Set(['bella-codebase', 'bella-codebase-2']))).toBe(
      'bella-codebase-3'
    );
  });

  it('keeps a de-collided handle inside the length bound', () => {
    const stem = 'a'.repeat(HANDLE_MAX_LENGTH);
    const derived = deriveHandle(stem, new Set([stem]));
    expect(derived).toBeDefined();
    expect(derived!.length).toBeLessThanOrEqual(HANDLE_MAX_LENGTH);
    expect(derived).toBe('a'.repeat(HANDLE_MAX_LENGTH - 2) + '-2');
    expect(validateHandle(derived!)).toEqual({ valid: true });
  });

  it('produces no collision over a fixture of every name shape on one machine', () => {
    const names = [
      'dopel',
      'mio-clicker-pm',
      'mio-click-code',
      'LifeOS',
      '144mono',
      '144x.co',
      'daltonpryce.example',
      'next_starter',
      'Art Blocks Analytics',
      'Bella Codebase',
      'DorkOS Marketplace',
      'temp-assetops-aced-iframe',
    ];
    const taken = new Set<string>();
    for (const name of names) {
      const derived = deriveHandle(name, taken);
      expect(derived).toBeDefined();
      expect(validateHandle(derived!)).toEqual({ valid: true });
      expect(taken.has(derived!)).toBe(false);
      taken.add(derived!);
    }
    expect(taken.size).toBe(names.length);
  });
});

describe('deriveQualifiedHandle', () => {
  const none = new Set<string>();

  it('can never produce a bare name, which is the whole point', () => {
    // The squat this closes: one message from somebody calling themselves
    // `Dalton` used to be enough to hold `@dalton` forever.
    for (const name of ['Dalton', 'ana', 'dorkos', 'everyone']) {
      const derived = deriveQualifiedHandle(name, 'telegram', none)!;
      expect(derived).not.toBe(name.toLowerCase());
      expect(derived.endsWith('.telegram')).toBe(true);
    }
  });

  it('de-collides after the qualifier, never inside it', () => {
    expect(deriveQualifiedHandle('Miguel', 'telegram', new Set(['miguel.telegram']))).toBe(
      'miguel.telegram-2'
    );
    expect(
      deriveQualifiedHandle('Miguel', 'telegram', new Set(['miguel.telegram', 'miguel.telegram-2']))
    ).toBe('miguel.telegram-3');
  });

  it('spends the length bound on the NAME and keeps the qualifier whole', () => {
    // A cut that ate the qualifier would put the result back in the namespace it
    // is being kept out of — the exact failure this function exists to prevent.
    const derived = deriveQualifiedHandle('a'.repeat(80), 'telegram', none)!;

    expect(derived).toHaveLength(HANDLE_MAX_LENGTH);
    expect(derived.endsWith('.telegram')).toBe(true);
    expect(validateHandle(derived)).toEqual({ valid: true });
  });

  it('gives nothing rather than falling back to an unqualified name', () => {
    // Every one of these could produce a legal BARE handle. Returning one would
    // reopen the hole, so the honest answer is that this namespace has no room.
    expect(deriveQualifiedHandle('日本語', 'telegram', none)).toBeUndefined();
    expect(deriveQualifiedHandle('Miguel', '', none)).toBeUndefined();
    expect(deriveQualifiedHandle('Miguel', '🙂', none)).toBeUndefined();
    // A qualifier long enough to leave no room for a name at all.
    expect(deriveQualifiedHandle('Miguel', 'a'.repeat(31), none)).toBeUndefined();
  });
});
