import { describe, expect, it } from 'vitest';
import { SHARING_CARD_KEY_MINT, takeSharingCardKey } from '../server-card-key';

describe('takeSharingCardKey', () => {
  it('mints the key once and leaves no global behind for other code in the process', () => {
    let mints = 0;
    const scope: Record<symbol, unknown> = {
      [SHARING_CARD_KEY_MINT]: () => (mints++ === 0 ? 'made-up-card-key' : null),
    };
    expect(takeSharingCardKey(scope)).toBe('made-up-card-key');
    expect(SHARING_CARD_KEY_MINT in scope).toBe(false);
    expect(takeSharingCardKey(scope)).toBeNull();
    expect(mints).toBe(1);
  });

  it('is null when this is not the desktop app’s server', () => {
    expect(takeSharingCardKey({})).toBeNull();
  });
});
