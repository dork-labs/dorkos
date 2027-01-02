/**
 * Which words the forward bar gives a caller with no browser session. A DorkOS on the web has no
 * computer password, so it must never be told to set one.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { env } from '../../env.js';
import { FORWARD_REFUSAL_MESSAGE, refuseForwardRead } from '../extensions-forward-bar.js';

const mutable = env as { DORKOS_SERVER_ROLE: string };
const startingRole = mutable.DORKOS_SERVER_ROLE;

afterEach(() => {
  mutable.DORKOS_SERVER_ROLE = startingRole;
});

/** What a key is told: a signed-in caller with no browser session. */
function toldOn(role: 'hub' | 'computer'): string {
  mutable.DORKOS_SERVER_ROLE = role;
  const reason = refuseForwardRead({
    headers: { 'x-client-id': 'w' },
    user: { userId: 'acct-owner', credential: 'api-key' },
    peerAddress: '203.0.113.9',
    forwardedAddress: '203.0.113.9',
    connectionEncrypted: true,
    ingress: 'direct',
  } as never);
  return reason ? FORWARD_REFUSAL_MESSAGE[reason] : 'let in';
}

describe('a caller with no browser session', () => {
  it('is told to open DorkOS on the web, and to set a computer password on a computer', () => {
    expect(toldOn('hub')).toBe('Nothing was sent. Open DorkOS in your browser first.');
    expect(toldOn('computer')).toMatch(/Set a computer password first/u);
  });
});
