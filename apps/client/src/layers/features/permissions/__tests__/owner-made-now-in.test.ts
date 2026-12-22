import { describe, expect, it } from 'vitest';
import {
  ownerMadeFolderParts,
  ownerMadeMovedNames,
  ownerMadeNowInFull,
} from '../lib/owner-made-copy';

describe('the "Now in" line', () => {
  it("splits the folder so the line can cut the parent and keep the folder's own name", () => {
    const folder = '/srv/work/clients/northwind/projects/harbor-operations-assistant';
    expect(ownerMadeFolderParts(folder)).toEqual({
      parent: '/srv/work/clients/northwind/projects/',
      leaf: 'harbor-operations-assistant',
    });
    expect(ownerMadeNowInFull(folder)).toBe(`Now in ${folder}`);
  });
});

describe('the grouped row names the moved agents', () => {
  it('names two or three, and counts the rest past three', () => {
    expect(ownerMadeMovedNames(['Harbor', 'Atlas'])).toBe('Harbor and Atlas');
    expect(ownerMadeMovedNames(['Harbor', 'Atlas', 'Nova'])).toBe('Harbor, Atlas and Nova');
    expect(ownerMadeMovedNames(['Harbor', 'Atlas', 'Nova', 'Kestrel'])).toBe(
      'Harbor, Atlas and 2 more'
    );
  });
});
