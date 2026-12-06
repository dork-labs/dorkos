import { describe, expect, it } from 'vitest';

import { raisedAgainst } from '../design-tokens/compare.ts';

const OLD = 'apps/client/src/layers/features/auth/ui/OldName.tsx';
const NEW = 'apps/client/src/layers/features/auth/ui/NewName.tsx';
const OTHER = 'apps/client/src/layers/features/auth/ui/Other.tsx';
const base = { 'raw-icon-size': { [OLD]: 2 } };
const renames = { [OLD]: NEW };

describe('a file git renamed keeps its design-token count (DOR-5598)', () => {
  it('reads the base count under the new name, so a rename at the same count passes', () => {
    expect(raisedAgainst({ 'raw-icon-size': { [NEW]: 2 } }, base, new Set(), {}, renames)).toEqual(
      []
    );
  });

  it('still refuses a renamed file whose count grew', () => {
    const found = raisedAgainst({ 'raw-icon-size': { [NEW]: 3 } }, base, new Set(), {}, renames);
    expect(found).toEqual([
      { kind: 'raised', rule: 'raw-icon-size', file: NEW, count: 3, baseline: 2 },
    ]);
  });

  it('does not hand the count to a file git did not record as the rename', () => {
    const found = raisedAgainst({ 'raw-icon-size': { [OTHER]: 1 } }, base, new Set(), {}, renames);
    expect(found[0]).toMatchObject({ kind: 'raised', file: OTHER, baseline: 0 });
  });

  it('keeps the old entry where this tree still holds the old name', () => {
    const current = { 'raw-icon-size': { [OLD]: 2, [NEW]: 1 } };
    const found = raisedAgainst(current, base, new Set(), {}, renames);
    expect(found).toEqual([
      { kind: 'raised', rule: 'raw-icon-size', file: NEW, count: 1, baseline: 0 },
    ]);
  });
});
