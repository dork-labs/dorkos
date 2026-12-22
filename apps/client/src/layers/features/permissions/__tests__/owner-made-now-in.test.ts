import { describe, expect, it } from 'vitest';
import { ownerMadeNowIn, ownerMadeNowInFull } from '../lib/owner-made-copy';

describe('the "Now in" line', () => {
  it('shows a short path whole', () => {
    expect(ownerMadeNowIn('/srv/agents/harbor')).toBe('Now in /srv/agents/harbor');
  });

  it("cuts a long path from the middle and keeps the folder's own name whole", () => {
    const folder = '/srv/work/clients/northwind/projects/harbor-operations-assistant';
    expect(ownerMadeNowIn(folder)).toBe('Now in /…/harbor-operations-assistant');
    expect(ownerMadeNowInFull(folder)).toBe(`Now in ${folder}`);
  });
});
