/**
 * A welcome naming a version this build never offered (Security's note on W4,
 * settled in W6): signed by the pinned key, it reads as `outdated`, as a
 * signed refusal does, and so starts no run of refusals and writes no audit
 * entry; the signature is checked before the version, so the same welcome
 * signed by another key is `unproved`. Real Ed25519 and X25519.
 */
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { encodeRelayFrame } from '@dorkos/shared/session-relay';
import {
  answerHello,
  finishComputerHandshake,
  pinnableKey,
  startComputerHandshake,
} from '../../channel.js';
import { handshakeFailure } from '../relay-keep-up.js';

const ORIGIN = 'https://home.example.test';
const homeKey = generateKeyPairSync('ed25519').privateKey;
const strangerKey = generateKeyPairSync('ed25519').privateKey;
const computerKey = generateKeyPairSync('ed25519').privateKey;

/** A home that answers version 2 to a hello offering 1 and 2, to a computer that speaks only 1. */
function finishAgainst(signer: KeyObject) {
  const handshake = startComputerHandshake('computer-1', [], '0.0.0', { min: 1, max: 2 });
  const answered = answerHello(
    handshake.helloText,
    'computer-1',
    { sign: (data) => sign(null, data, signer), origin: ORIGIN },
    { min: 1, max: 2 }
  );
  if (!answered.ok) throw new Error('the home did not answer');
  expect(answered.answer).toMatchObject({ type: 'welcome', version: 2 });
  return finishComputerHandshake(
    handshake,
    encodeRelayFrame(answered.answer)!,
    { hubOrigin: ORIGIN, hubKey: pinnableKey(homeKey), computerKey },
    { min: 1, max: 1 }
  );
}

describe('a welcome naming a version this build never offered', () => {
  it('is outdated when the pinned key signed it', () => {
    const finished = finishAgainst(homeKey);
    expect(finished).toEqual({ ok: false, reason: 'bad-version' });
    expect(handshakeFailure('bad-version')).toBe('outdated');
  });

  it('is unproved when another key signed it: the signature comes first', () => {
    const finished = finishAgainst(strangerKey);
    expect(finished).toEqual({ ok: false, reason: 'unverified' });
    expect(handshakeFailure('unverified')).toBe('unproved');
    expect(handshakeFailure('refused')).toBe('outdated');
  });
});
