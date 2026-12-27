/**
 * `http.callerFacts: ['signInAsked']`: whether the session gate asked this request for a
 * credential, as the delivery status route asked it by hand (`credentialGated`).
 */
import { describe, expect, it } from 'vitest';
import { credentialGated } from '../../services/core/auth/gate-policy.js';
import { CALLER_ROWS, callerFactsHarness } from './caller-facts-harness.js';

const { answers, install } = callerFactsHarness(
  ['signInAsked'],
  ({ signInAsked }) => ({ signInAsked }),
  (facts) => ({ signInAsked: credentialGated(facts) })
);

describe('http.callerFacts, a sign-in that was asked for', () => {
  it.each(CALLER_ROWS)('$kind with $headers reads as on the hand route', async (row) => {
    const [hand, rest, invoke] = await answers(row);
    expect(rest).toEqual(hand);
    expect(invoke).toEqual(hand);
  });

  it('follows the gate, not who is calling', async () => {
    const asked = async (kind: Parameters<typeof answers>[0]['kind']) =>
      (await answers({ kind, headers: {} }))[1]!.told.signInAsked;
    expect(await asked('person, login on')).toBe(true);
    expect(await asked('program key')).toBe(true);
    expect(await asked('network')).toBe(true);
    expect(await asked('person, login off')).toBe(false);
    expect(await asked('verified agent')).toBe(false);
  });

  it('never reads it from the input', async () => {
    const res = await install
      .as('person, login off', 'get', '/api/probe-facts?signInAsked=true')
      .set('X-Sign-In-Asked', 'true');
    expect(res.body.told).toEqual({ signInAsked: false });
  });
});
