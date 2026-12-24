/**
 * @vitest-environment node
 *
 * Proof G1 (spec `space-computer-contract` §5.6, W10): a rules copy, a relay
 * transcript and a link message are signed under labels of their own, so a
 * signature over one never passes as another, and a computer's own key never
 * signs a copy.
 */
import { generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { relayFinishTranscript, relayWelcomeTranscript } from '@dorkos/shared/session-relay';
import type { RelayLinkRequestV2 } from '@dorkos/shared/wire/link';
import { decodeRulesCopy, encodeRulesCopy } from '@dorkos/shared/wire/rules';
import {
  answerHello,
  finishComputerHandshake,
  pinnableKey,
  startComputerHandshake,
} from '../channel.js';
import { signAsComputer } from '../link/computer-signing.js';
import {
  relayLinkAnswerBytes,
  relayLinkCodeHash,
  signRelayLinkRequest,
  verifyRelayLinkResponse,
} from '../link-signature.js';

const ORIGIN = 'https://home.example.test';
const COMPUTER_ID = 'cmp-otter';

const homeKey = generateKeyPairSync('ed25519').privateKey;
const computerKey = generateKeyPairSync('ed25519').privateKey;
const home = { sign: (data: Uint8Array) => sign(null, data, homeKey), origin: ORIGIN };

/** A rules copy and the home's signature over it. */
const COPY = encodeRulesCopy({ agentId: 'agent-wren', computerId: COMPUTER_ID, version: 4 });
const COPY_SIGNATURE = home.sign(COPY).toString('base64url');

/** A started handshake and the home's real `welcome` to it. */
function welcome() {
  const handshake = startComputerHandshake(COMPUTER_ID, ['session.stream'], '0.150.0');
  const answered = answerHello(handshake.helloText, COMPUTER_ID, home);
  if (!answered.ok || answered.answer.type !== 'welcome') throw new Error('home refused');
  return { handshake, answer: answered.answer };
}

/** A computer's signed v2 link request and the home's real answer to it. */
function link() {
  const request = signRelayLinkRequest<RelayLinkRequestV2>(
    {
      v: 2,
      code: 'ABCD-EFGH',
      computerId: COMPUTER_ID,
      secretHash: randomBytes(32).toString('base64url'),
      computerName: 'Otter Box',
    },
    ORIGIN,
    computerKey
  );
  const fields = {
    v: 2,
    hubKey: pinnableKey(homeKey),
    role: 'agent-computer',
    linkedVia: 'ssh-forward',
    dialPath: '/relay/computer',
  } as const;
  const bytes = relayLinkAnswerBytes(request, ORIGIN, relayLinkCodeHash(request.code), fields);
  return {
    request,
    bytes,
    answer: { ...fields, signature: home.sign(bytes).toString('base64url') },
  };
}

const pins = { hubOrigin: ORIGIN, hubKey: pinnableKey(homeKey), computerKey };

describe('a rules copy and the relay never stand in for each other (G1)', () => {
  it('a copy signature fails as a relay welcome, which passes with its own', () => {
    const real = welcome();
    expect(finishComputerHandshake(real.handshake, JSON.stringify(real.answer), pins).ok).toBe(
      true
    );
    const forged = welcome();
    const answer = { ...forged.answer, signature: COPY_SIGNATURE };
    expect(finishComputerHandshake(forged.handshake, JSON.stringify(answer), pins)).toEqual({
      ok: false,
      reason: 'unverified',
    });
  });

  it('a copy signature fails as a link answer, which passes with its own', () => {
    const { request, answer } = link();
    expect(verifyRelayLinkResponse(answer, request, ORIGIN)).toBe(true);
    const forged = { ...answer, signature: COPY_SIGNATURE };
    expect(verifyRelayLinkResponse(forged, request, ORIGIN)).toBe(false);
  });

  it('a welcome or link answer, signed by the home, fails as a copy', () => {
    const { handshake, answer } = welcome();
    const welcomeBytes = relayWelcomeTranscript(
      { helloText: handshake.helloText, hubOrigin: ORIGIN },
      answer.version,
      answer.ephemeralKey
    );
    const welcomeSig = Buffer.from(answer.signature, 'base64url');
    expect(verify(null, welcomeBytes, homeKey, welcomeSig)).toBe(true);
    expect(decodeRulesCopy(welcomeBytes)).toEqual({ ok: false, reason: 'label' });
    expect(verify(null, COPY, homeKey, welcomeSig)).toBe(false);

    const linked = link();
    expect(decodeRulesCopy(linked.bytes)).toEqual({ ok: false, reason: 'label' });
    expect(verify(null, COPY, homeKey, Buffer.from(linked.answer.signature, 'base64url'))).toBe(
      false
    );
  });

  it("refuses a copy on the computer's own signing path", () => {
    expect(() => signAsComputer(COPY, computerKey)).toThrow(/never signs a rules copy/);
    const finish = relayFinishTranscript({ helloText: '{}', hubOrigin: ORIGIN }, 1, 'e');
    expect(signAsComputer(finish, computerKey)).toHaveLength(64);
  });
});
