/** Finding every person's setting in a chat connection's config. */
import { describe, expect, it } from 'vitest';

import { personSettingsIn } from '../relay-adapter-setting-routes.js';

describe('personSettingsIn', () => {
  it('finds every env: and keychain: setting, nested anywhere, once each', () => {
    expect(
      personSettingsIn({
        a: 'env:ONE',
        b: { c: ['keychain:TWO', 'plain'], d: 'env:ONE' },
        e: 'secret:not-a-person-kind',
      })
    ).toEqual(['ONE', 'TWO']);
  });
});
