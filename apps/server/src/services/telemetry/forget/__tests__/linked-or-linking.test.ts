/**
 * "Forget this install" counts a link waiting for approval as linked (DOR-5745):
 * dorkos.ai may merge the id that link sent before its key arrives here.
 */
import { describe, expect, it } from 'vitest';

import { linkedOrLinking } from '../forget-install.js';

const link = (linked: boolean, state: string) => ({
  isLinked: () => linked,
  getStatus: () => ({ state }),
});

describe('linkedOrLinking', () => {
  it('counts a computer linked now', () => {
    expect(linkedOrLinking(link(true, 'linked'))).toBe(true);
  });

  it('counts a first link still waiting for approval', () => {
    // Fails if only a saved key counts.
    expect(linkedOrLinking(link(false, 'pending'))).toBe(true);
  });

  it.each(['idle', 'expired', 'denied', 'unlinked'])('does not count %s', (state) => {
    expect(linkedOrLinking(link(false, state))).toBe(false);
  });
});
