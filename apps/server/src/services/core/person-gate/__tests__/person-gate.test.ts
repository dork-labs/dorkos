/**
 * The person gate unwired (spec `computer-side-starts-alone` §7.5, C6): a
 * computer that composed no front door answers every question about a person
 * the refusing way.
 */
import type { IncomingMessage } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  UNWIRED_PERSON_GATE,
  personGate,
  setPersonGate,
  type PersonGate,
  type PersonRequestFacts,
} from '../person-gate.js';

const facts: PersonRequestFacts = {
  headers: { cookie: 'better-auth.session_token=fixture' },
  peerAddress: '127.0.0.1',
  ingress: 'direct',
};
const upgrade = {
  headers: {},
  socket: { remoteAddress: '127.0.0.1' },
  url: '/api/terminal/ws',
} as unknown as Pick<IncomingMessage, 'headers' | 'socket' | 'url'>;

afterEach(() => setPersonGate(undefined));

describe('the person gate, unwired', () => {
  it('is the refusing gate until startup hands one over', () => {
    expect(personGate()).toBe(UNWIRED_PERSON_GATE);
  });

  it('asks every request for more than it can give', () => {
    expect(personGate().accessFor(facts)).toBe('refused');
  });

  it('proves nobody from any credential', async () => {
    await expect(personGate().verifyPerson(facts)).resolves.toBeNull();
    await expect(personGate().cookiePersonAtThisComputer(facts.headers.cookie)).resolves.toBeNull();
  });

  it('refuses every upgrade at the network level', () => {
    expect(personGate().refusesUpgradeFromNetwork(upgrade, '/api/terminal/ws')).toBe(true);
  });

  it('knows no owner, no stored sign-in, and may not be exposed', () => {
    expect(personGate().canExpose()).toBe(false);
    expect(personGate().ownerAccount()).toBeNull();
    expect(personGate().sessionRecord('session-1')).toBeNull();
  });

  it('closes a live connection at once rather than hold it with nothing to end it', () => {
    const close = vi.fn();
    const unregister = personGate().registerLiveConnection('session-1', 'user-1', close);
    expect(close).toHaveBeenCalledTimes(1);
    expect(() => unregister()).not.toThrow();
    expect(close).toHaveBeenCalledTimes(1);
    const user = { userId: 'user-1', credential: 'api-key', credentialId: 'key-1' } as const;
    personGate().registerWithCredential(user, close);
    expect(close).toHaveBeenCalledTimes(2);
    // A close that throws still registers nothing.
    expect(() =>
      personGate().registerLiveConnection('session-1', 'user-1', () => {
        throw new Error('already closed');
      })
    ).not.toThrow();
  });

  it('answers through the wired gate, and refuses again once it is cleared', () => {
    const wired = { ...UNWIRED_PERSON_GATE, canExpose: () => true } satisfies PersonGate;
    setPersonGate(wired);
    expect(personGate().canExpose()).toBe(true);
    setPersonGate(undefined);
    expect(personGate().canExpose()).toBe(false);
  });
});
