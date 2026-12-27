/**
 * `http.callerFacts` for where an answer comes from: this computer, a signed-in browser session,
 * a desk with no owner yet, or a named other device, as the approval routes asked by hand.
 */
import { describe, expect, it } from 'vitest';
import { requestFactsFor } from '../../http/__tests__/described-request.js';
import { isAtThisComputer } from '../../services/core/auth/gate-policy.js';
import { remoteAnswerDevice } from '../../services/core/auth/sessions/remote-answer-device.js';
import { callerFactsFor } from '../capability-caller-facts.js';
import { deskGoesOnWithoutSheet } from '../step-up-guard.js';
import { CALLER_ROWS, callerFactsHarness } from './caller-facts-harness.js';

const DECLARED = [
  'atThisComputer',
  'signedInSession',
  'goesOnWithoutSheet',
  'answeringFrom',
  'connectionEncrypted',
] as const;
const { answers, install } = callerFactsHarness(
  DECLARED,
  async ({
    atThisComputer,
    signedInSession,
    goesOnWithoutSheet,
    answeringFrom,
    connectionEncrypted,
  }) => ({
    atThisComputer,
    connectionEncrypted,
    signedInSession,
    goesOnWithoutSheet,
    from: (await answeringFrom!()) ?? null,
  }),
  async (facts) => ({
    atThisComputer: isAtThisComputer(facts),
    connectionEncrypted: facts.connectionEncrypted,
    // As the extension decision routes ask it.
    signedInSession: !(facts.user?.credential !== 'cookie' || !facts.user.sessionId),
    goesOnWithoutSheet: deskGoesOnWithoutSheet(facts),
    from: (await remoteAnswerDevice(facts))?.label ?? null,
  })
);

describe('http.callerFacts, the place', () => {
  it.each(CALLER_ROWS)('$kind with $headers reads as on the hand routes', async (row) => {
    const [hand, rest, invoke] = await answers(row);
    expect(rest).toEqual(hand);
    expect(invoke).toEqual(hand);
  });

  it('names another device only for a signed-in one, and calls no key a session', async () => {
    const network = (await answers({ kind: 'network', headers: {} }))[1]!.told;
    expect(network).toMatchObject({ atThisComputer: false, signedInSession: true });
    expect(network.from).toMatch(/on your network$/);
    const key = (await answers({ kind: 'program key', headers: {} }))[1]!.told;
    expect(key).toMatchObject({ signedInSession: false, from: null });
    for (const kind of ['person, login on', 'person, login off'] as const) {
      const here = (await answers({ kind, headers: {} }))[1]!.told;
      // An owner exists, so even the person at this computer confirms.
      expect(here).toMatchObject({ atThisComputer: true, goesOnWithoutSheet: false, from: null });
    }
  });

  it('calls a connection encrypted by its socket, never by a header', async () => {
    const encrypted = async (described: Parameters<typeof requestFactsFor>[0]) =>
      callerFactsFor(await requestFactsFor(described), { callerFacts: DECLARED })!
        .connectionEncrypted;
    expect(await encrypted({ encrypted: true })).toBe(true);
    expect(await encrypted({ headers: { 'X-Forwarded-Proto': 'https' } })).toBe(false);
  });

  it('never takes a tunnel for this computer, whatever its headers say', async () => {
    const res = await install
      .asUnsignedFrom('own-tunnel', 'get', '/api/probe-facts')
      .set('X-Forwarded-For', '127.0.0.1');
    if (res.status === 200) expect(res.body.told.atThisComputer).toBe(false);
    else expect(res.status).toBe(401);
  });
});
