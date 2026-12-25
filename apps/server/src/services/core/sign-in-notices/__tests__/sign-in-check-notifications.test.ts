import { describe, expect, it } from 'vitest';
import { SIGN_IN_CHECK_ENTRIES } from '../sign-in-check-notifications.js';

// Security condition C12: the rows moved out of `core/auth` as metadata only.
// A sign-in change is told to the owner here and never carried to a chat bridge.
describe('sign-in check notifications', () => {
  it('never relay', () => {
    for (const entry of Object.values(SIGN_IN_CHECK_ENTRIES)) expect(entry.relay).toBe('never');
  });
});
