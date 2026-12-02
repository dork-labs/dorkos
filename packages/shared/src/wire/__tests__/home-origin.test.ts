/**
 * H10 (spec `space-computer-contract` §15.1, step W6): which home origins a
 * computer may pin and dial. Plain `http` only for the two pipes, only to a
 * literal loopback (an SSH forward) or the VM's host address, only for an
 * agent computer dialling a Mac; `ws:` only where that holds.
 */
import { describe, expect, it } from 'vitest';
import {
  RELAY_HUB_DIAL_PATH,
  RELAY_MAC_DIAL_PATH,
  homeOriginAllowed,
  relayDialUrl,
  type HomeOriginLink,
} from '../link.js';

const FORWARD: HomeOriginLink = {
  role: 'agent-computer',
  linkedVia: 'ssh-forward',
  dialPath: RELAY_MAC_DIAL_PATH,
};
const VM: HomeOriginLink = { ...FORWARD, linkedVia: 'local-vm' };
const HUB: HomeOriginLink = { role: 'computer', linkedVia: 'https', dialPath: RELAY_HUB_DIAL_PATH };

describe('the home origins a pin may name (H10)', () => {
  it('refuses http on a pin linked over https, and keeps https for every hub', () => {
    expect(homeOriginAllowed('http://me.dorkos.app', HUB)).toBe(false);
    expect(homeOriginAllowed('http://127.0.0.1:4100', { ...FORWARD, linkedVia: 'https' })).toBe(
      false
    );
    expect(homeOriginAllowed('https://me.dorkos.app', HUB)).toBe(true);
  });

  it('takes a literal loopback with a port for an SSH forward, v4 and v6', () => {
    expect(homeOriginAllowed('http://127.0.0.1:41000', FORWARD)).toBe(true);
    expect(homeOriginAllowed('http://[::1]:41000', FORWARD)).toBe(true);
  });

  it('refuses anything else for an SSH forward: a name, another address, no port, a path', () => {
    for (const origin of [
      'http://localhost:41000',
      'http://10.0.0.5:41000',
      'http://127.0.0.2:41000',
      'http://127.0.0.1.nip.io:41000',
      'http://192.168.5.2:41000',
      'http://127.0.0.1',
      'http://127.0.0.1:41000/relay',
      'ftp://127.0.0.1:41000',
    ]) {
      expect(homeOriginAllowed(origin, FORWARD), origin).toBe(false);
    }
  });

  it('takes only the VM host address for the VM, and nothing for a computer or the hub path', () => {
    expect(homeOriginAllowed('http://192.168.5.2:41000', VM)).toBe(true);
    expect(homeOriginAllowed('http://127.0.0.1:41000', VM)).toBe(false);
    expect(homeOriginAllowed('http://192.168.5.3:41000', VM)).toBe(false);
    expect(homeOriginAllowed('http://127.0.0.1:41000', { ...FORWARD, role: 'computer' })).toBe(
      false
    );
    expect(
      homeOriginAllowed('http://127.0.0.1:41000', { ...FORWARD, dialPath: RELAY_HUB_DIAL_PATH })
    ).toBe(false);
  });
});

describe('the URL a computer dials', () => {
  it('turns https into wss, and http into ws only where the signed pipe allows it', () => {
    expect(relayDialUrl({ ...HUB, hubOrigin: 'https://me.dorkos.app' })).toBe(
      'wss://me.dorkos.app/api/relay/computer'
    );
    expect(relayDialUrl({ ...FORWARD, hubOrigin: 'http://127.0.0.1:41000' })).toBe(
      'ws://127.0.0.1:41000/relay/computer'
    );
    expect(relayDialUrl({ ...VM, hubOrigin: 'http://192.168.5.2:41000' })).toBe(
      'ws://192.168.5.2:41000/relay/computer'
    );
  });

  it('dials nothing for an origin its pin does not allow', () => {
    expect(relayDialUrl({ ...HUB, hubOrigin: 'http://me.dorkos.app' })).toBeNull();
    expect(relayDialUrl({ ...FORWARD, hubOrigin: 'http://10.0.0.5:41000' })).toBeNull();
  });
});
