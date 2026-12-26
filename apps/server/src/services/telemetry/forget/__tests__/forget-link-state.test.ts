/**
 * How "Forget this install" reads the link (DOR-5745, DOR-5797): a link waiting
 * for approval wins over a key already held, because the id that link sent may
 * join an account before its key arrives here.
 */
import { describe, expect, it } from 'vitest';

import { forgetLinkState } from '../forget-install.js';

const link = (linked: boolean, state: string) => ({
  isLinked: () => linked,
  getStatus: () => ({ state }),
});

describe('forgetLinkState', () => {
  it.each([
    [true, 'linked', 'linked'],
    // A first link, then "Link again" on a computer that still holds its key.
    [false, 'pending', 'linking'],
    [true, 'pending', 'linking'],
    [false, 'idle', 'none'],
    [false, 'unlinked', 'none'],
  ] as const)('a held key %s in state %s reads as %s', (linked, state, expected) => {
    expect(forgetLinkState(link(linked, state))).toBe(expected);
  });
});
