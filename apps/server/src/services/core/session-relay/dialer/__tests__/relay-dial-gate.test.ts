/**
 * The one dial gate (spec `space-computer-contract` §4.3 and the W6 row;
 * Security's C1), one row per fact: an agent computer's own link to its home
 * dials on the signed pin and the server's role alone, never reading the
 * experiment, Remote Access or the owner check; every other pin keeps W4's
 * three gates.
 */
import { describe, expect, it } from 'vitest';
import { pinAs } from '../../__tests__/keep-up-rig.js';
import { attachedToHome, relayDialGate, type RelayDialFacts } from '../relay-dial-gate.js';
import type { RelayPin } from '../../pin-store.js';
import type { ServerRole } from '../../../../../lib/server-role.js';

/** A reader the gate must not call for this row. */
const never = (name: string) => () => {
  throw new Error(`read ${name}`);
};

function facts(
  pin: RelayPin | null,
  role: ServerRole,
  on: Partial<Record<'experiment' | 'remote' | 'owner', boolean>> = {}
): RelayDialFacts {
  return {
    readPin: () => pin,
    serverRole: () => role,
    experimentOn: () => on.experiment ?? true,
    remoteAccessOn: () => on.remote ?? true,
    exposureAllowed: () => on.owner ?? true,
  };
}

describe('the dial gate', () => {
  it('lets an agent computer’s own link dial with nothing else read', () => {
    const pin = pinAs('agent-computer');
    const gate = relayDialGate({
      readPin: () => pin,
      serverRole: () => 'agent-computer',
      experimentOn: never('the experiment'),
      remoteAccessOn: never('Remote Access'),
      exposureAllowed: never('the owner check'),
    });
    expect(gate).toEqual({ pin, ownerOk: true });
    expect(attachedToHome(pin, 'agent-computer')).toBe(true);
  });

  it('still refuses that link while paused', () => {
    expect(relayDialGate(facts(pinAs('agent-computer', true), 'agent-computer')).pin).toBeNull();
  });

  it('keeps all three gates for an agent-computer pin on a person’s own computer', () => {
    const pin = pinAs('agent-computer');
    expect(relayDialGate(facts(pin, 'computer', { experiment: false })).pin).toBeNull();
    expect(relayDialGate(facts(pin, 'computer', { remote: false })).pin).toBeNull();
    expect(relayDialGate(facts(pin, 'computer', { owner: false }))).toEqual({
      pin,
      ownerOk: false,
    });
    expect(relayDialGate(facts(pin, 'computer'))).toEqual({ pin, ownerOk: true });
  });

  it('keeps all three gates for a computer pin, on an agent computer too', () => {
    const pin = pinAs('computer');
    expect(attachedToHome(pin, 'agent-computer')).toBe(false);
    expect(relayDialGate(facts(pin, 'agent-computer', { experiment: false })).pin).toBeNull();
    expect(relayDialGate(facts(pin, 'agent-computer', { remote: false })).pin).toBeNull();
    expect(relayDialGate(facts(pin, 'agent-computer', { owner: false })).ownerOk).toBe(false);
  });
});
