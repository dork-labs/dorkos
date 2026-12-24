/**
 * A hub's own Ed25519 signing key (`hub-signing-key.ts`): made once, kept on
 * disk for this user only, never replaced, and used for relay transcripts and
 * nothing else.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPublicKey, verify } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const role = vi.hoisted(() => ({ value: 'hub' as 'computer' | 'hub' }));
vi.mock('../../../../lib/server-role.js', () => ({ currentServerRole: () => role.value }));

const key = await import('../hub-signing-key.js');
const serving = await import('../hub-serving.js');

/** A serving state, as after a confirmed assignment. */
const SERVING = {
  state: 'serving',
  assignment: {
    state: 'assigned',
    assignmentId: 'asg_1',
    assignedAt: '2026-11-03T09:00:00Z',
    ownerAccountId: 'acct_1',
    issuer: 'https://accounts.example.invalid',
    address: 'https://hub.example.invalid',
    frontDoorProof: { header: 'x-example-proof', secret: 's'.repeat(40) },
  },
} as const;

/** A relay transcript, as `@dorkos/shared` builds one. */
const TRANSCRIPT = new TextEncoder().encode(
  [
    'dorkos-session-relay/v1',
    'welcome',
    'https://hub.example.invalid',
    '{"hello":1}',
    '1',
    'k',
  ].join('\n')
);

let home: string;

beforeEach(() => {
  role.value = 'hub';
  key.resetHubSigningKeyForTests();
  serving.resetHubServingStateForTests();
  serving.setHubServingState(SERVING);
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-hub-key-'));
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

/** Verify a signature against a base64url raw public key. */
function verifies(publicKey: string, data: Uint8Array, signature: Buffer): boolean {
  const pub = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' });
  return verify(null, data, pub, signature);
}

describe('the hub signing key', () => {
  it('does not exist until the hub first confirms', () => {
    expect(key.loadHubSigningKey(home)).toBe(false);
    expect(() => key.hubSigningPublicKey()).toThrow(/no signing key yet/);
    expect(() => key.signRelayTranscriptWithHubKey(TRANSCRIPT)).toThrow(/no signing key yet/);
  });

  it('is made once, as raw 32-byte base64url, and kept for this user only', () => {
    const publicKey = key.ensureHubSigningKey(home)!;
    expect(publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(key.hubSigningPublicKey()).toBe(publicKey);
    const file = path.join(home, key.HUB_SIGNING_KEY_FILE);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(home)).toEqual([key.HUB_SIGNING_KEY_FILE]);
    // A restart reads the same key back; it is never replaced.
    key.resetHubSigningKeyForTests();
    expect(key.loadHubSigningKey(home)).toBe(true);
    expect(key.ensureHubSigningKey(home)).toBe(publicKey);
  });

  it('signs a relay transcript, and the signature checks against the public half', () => {
    const publicKey = key.ensureHubSigningKey(home)!;
    const signature = key.signRelayTranscriptWithHubKey(TRANSCRIPT);
    expect(signature).toHaveLength(64);
    expect(verifies(publicKey, TRANSCRIPT, signature)).toBe(true);
  });

  it('signs under the exact label list only, a whole line each, never a prefix', () => {
    key.ensureHubSigningKey(home);
    expect(key.HUB_KEY_SIGNS_ONLY).toEqual([
      'dorkos-session-relay/v1\n',
      'dorkos-agent-rules/v1\n',
    ]);
    for (const text of [
      'hello',
      'dorkos-session-relay/v1',
      'dorkos-session-relay/v2\nwelcome',
      'dorkos-session-relay/v10\nwelcome',
      'dorkos-agent-rules/v1x\n{}',
      'dorkos-agent-rules/v\n{}',
      'x\ndorkos-session-relay/v1\n',
    ]) {
      const data = new TextEncoder().encode(text);
      expect(() => key.signRelayTranscriptWithHubKey(data), text).toThrow(/only/);
      expect(() => key.signRulesCopyWithHubKey(data), text).toThrow(/only/);
    }
  });

  it('gives the relay a signer that never signs a rules copy', () => {
    key.ensureHubSigningKey(home);
    expect(key.signRelayTranscriptWithHubKey(TRANSCRIPT)).toHaveLength(64);
    expect(() =>
      key.signRelayTranscriptWithHubKey(new TextEncoder().encode('dorkos-agent-rules/v1\n{}'))
    ).toThrow(/relay transcripts only/);
  });

  it('gives the rules signer a signer that never signs a relay transcript', () => {
    key.ensureHubSigningKey(home);
    const copy = new TextEncoder().encode('dorkos-agent-rules/v1\n{}');
    expect(key.signRulesCopyWithHubKey(copy)).toHaveLength(64);
    expect(() => key.signRulesCopyWithHubKey(TRANSCRIPT)).toThrow(/rules copies only/);
  });

  it('is never there on a person`s own computer', () => {
    key.ensureHubSigningKey(home);
    role.value = 'computer';
    expect(() => key.hubSigningPublicKey()).toThrow(/Only a hub/);
    expect(() => key.signRelayTranscriptWithHubKey(TRANSCRIPT)).toThrow(/Only a hub/);
  });

  it('never makes a key when it may not, and leaves no stray partial file', () => {
    expect(key.ensureHubSigningKey(home, false)).toBeNull();
    expect(fs.readdirSync(home)).toEqual([]);
    fs.writeFileSync(path.join(home, `${key.HUB_SIGNING_KEY_FILE}.999.tmp`), 'half a key');
    key.ensureHubSigningKey(home);
    expect(fs.readdirSync(home)).toEqual([key.HUB_SIGNING_KEY_FILE]);
  });

  it('signs nothing once the hub stops serving', () => {
    key.ensureHubSigningKey(home);
    serving.setHubServingState({ state: 'ended' });
    expect(() => key.signRelayTranscriptWithHubKey(TRANSCRIPT)).toThrow(/does not serve/);
    expect(() => key.hubSigningPublicKey()).toThrow(/does not serve/);
  });

  it('refuses a key file that does not hold an Ed25519 key', () => {
    fs.writeFileSync(path.join(home, key.HUB_SIGNING_KEY_FILE), 'not a key');
    expect(() => key.loadHubSigningKey(home)).toThrow();
  });
});
