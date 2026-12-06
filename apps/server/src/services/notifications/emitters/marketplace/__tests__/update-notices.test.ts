import { describe, expect, it } from 'vitest';
import { MARKETPLACE_UPDATE_ENTRIES } from '../update-notices.js';

const security = MARKETPLACE_UPDATE_ENTRIES['marketplace.security_update'];
const behind = MARKETPLACE_UPDATE_ENTRIES['marketplace.updates_available'];

describe('marketplace update notices (DOR-3069, DOR-3829)', () => {
  it("writes out hidden characters in a marketplace's version, and cuts a long one", () => {
    // Purpose: review Should 5. A version is the marketplace's own text.
    const payload = {
      installPath: '/p/flow',
      name: 'flow',
      from: '1.0.0',
      to: `2‮run this${'x'.repeat(80)}`,
    };

    const body = security.body!(payload);

    expect(body).not.toContain('‮');
    expect(body).toContain('<U+202E>');
    expect(body).toContain('…');
  });

  it('names three packages in a row, then says how many more', () => {
    const packages = ['a', 'b', 'c', 'd', 'e'].map((name) => ({
      name,
      from: '1.0.0',
      to: '1.1.0',
    }));

    expect(behind.title({ packages })).toBe('5 packages have updates');
    expect(behind.body!({ packages })).toBe(
      'a 1.0.0 → 1.1.0, b 1.0.0 → 1.1.0, c 1.0.0 → 1.1.0, and 2 more'
    );
  });
});
