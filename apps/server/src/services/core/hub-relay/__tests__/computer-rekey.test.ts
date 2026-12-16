/**
 * A linked computer re-keying after its hub signed everyone out
 * (`computer-rekey.ts`), over the real computer store and real Ed25519 keys:
 * only a signature by the key the hub pinned, over a fresh challenge, this
 * hub's address and this computer's id, gets a new secret, and only once.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pinnableKey } from '../../session-relay/channel.js';
import { verifyByRawKey } from '../../session-relay/link-signature.js';
import {
  endRelaySecrets,
  findComputerBySecret,
  readLinkedComputers,
  rekeyLinkedComputer,
  relaySecretHash,
  storeLinkedComputer,
} from '../computer-store.js';
import {
  REKEY_CHALLENGE_TTL_MS,
  REKEY_SPENT_MAX,
  RekeyChallengeBook,
  answerRekey,
  type RekeyDeps,
} from '../computer-rekey.js';
import { rekeyTranscript, type RekeyRequest } from '@dorkos/shared/wire/rekey';

const HUB = 'https://hub-1.example.invalid';

let home: string;
let now: number;
let deps: RekeyDeps;
let macKey: KeyObject;

/** Link a computer under `key`; its first relay secret. */
async function link(computerId: string, key: KeyObject): Promise<string> {
  const secret = randomBytes(32).toString('base64url');
  await storeLinkedComputer(
    {
      computerId,
      secretHash: relaySecretHash(secret),
      computerKey: pinnableKey(key),
      role: 'computer',
      linkedVia: 'https',
    },
    home
  );
  return secret;
}

/** The new relay secret the computer picked. */
const NEW_SECRET = randomBytes(32).toString('base64url');

/** A re-key to `secret` for `computerId` over `challenge`, signed by `key`. */
function signed(
  computerId: string,
  challenge: string,
  key: KeyObject,
  hubOrigin = HUB,
  secret = NEW_SECRET
): RekeyRequest {
  const secretHash = relaySecretHash(secret);
  const signature = sign(
    null,
    rekeyTranscript({ challenge, hubOrigin, computerId, secretHash }),
    key
  );
  return { v: 1, computerId, challenge, secretHash, signature: signature.toString('base64url') };
}

const newKey = () => generateKeyPairSync('ed25519').privateKey;

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-rekey-'));
  now = Date.parse('2026-12-07T12:00:00Z');
  macKey = newKey();
  await link('mac-1', macKey);
  await endRelaySecrets(new Date(Date.now() + 60_000), home);
  deps = {
    servingOrigin: () => HUB,
    challenges: new RekeyChallengeBook(() => now),
    pinnedKeyToRekey: (computerId, secretHash) => {
      const row = readLinkedComputers(home).find((c) => c.computerId === computerId);
      return row && (row.rekeyNeeded || row.secretHash === secretHash) ? row.computerKey : null;
    },
    rekey: (computerId, hash) => rekeyLinkedComputer(computerId, hash, home),
    verify: verifyByRawKey,
  };
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe('a computer re-keying', () => {
  it('takes the secret it picked, for a fresh challenge signed by its pinned key', async () => {
    const { challenge } = deps.challenges.mint('mac-1');
    expect(await answerRekey(signed('mac-1', challenge, macKey), deps)).toEqual({ kind: 'ok' });
    const row = findComputerBySecret(NEW_SECRET, home);
    expect(row?.computerId).toBe('mac-1');
    expect(row?.rekeyNeeded).toBeUndefined();
  });

  it('answers the same re-key again after its answer was lost, and nothing else', async () => {
    await answerRekey(signed('mac-1', deps.challenges.mint('mac-1').challenge, macKey), deps);
    const again = signed('mac-1', deps.challenges.mint('mac-1').challenge, macKey);
    expect(await answerRekey(again, deps)).toEqual({ kind: 'ok' });
    // Once re-keyed, another secret is refused: only the same one is a retry.
    const other = randomBytes(32).toString('base64url');
    const another = signed('mac-1', deps.challenges.mint('mac-1').challenge, macKey, HUB, other);
    expect(await answerRekey(another, deps)).toEqual({ kind: 'refused' });
    expect(findComputerBySecret(NEW_SECRET, home)?.computerId).toBe('mac-1');
  });

  it('is refused when the same request is sent again, even for a computer still marked', async () => {
    // A store that never unmarks: only the spent challenge can refuse the replay.
    const keepsMarked = { ...deps, rekey: async () => true };
    const { challenge } = keepsMarked.challenges.mint('mac-1');
    const request = signed('mac-1', challenge, macKey);
    expect((await answerRekey(request, keepsMarked)).kind).toBe('ok');
    expect(await answerRekey(request, keepsMarked)).toEqual({ kind: 'refused' });
  });

  it('keeps a computer`s challenge good however many others are asked for and spent', async () => {
    const { challenge } = deps.challenges.mint('mac-1');
    for (let i = 0; i < 100; i++) {
      // Someone else's, minted in the same instant and spent on a bad try.
      const theirs = deps.challenges.mint('mac-1').challenge;
      await answerRekey(signed('mac-1', theirs, newKey()), deps);
    }
    expect((await answerRekey(signed('mac-1', challenge, macKey), deps)).kind).toBe('ok');
  });

  it('is refused when replayed before the first try lands, and the challenge is spent by a bad try', async () => {
    const { challenge } = deps.challenges.mint('mac-1');
    expect(await answerRekey(signed('mac-1', challenge, newKey()), deps)).toEqual({
      kind: 'refused',
    });
    expect(await answerRekey(signed('mac-1', challenge, macKey), deps)).toEqual({
      kind: 'refused',
    });
  });

  it('is refused signed by any other key, for another hub, or for another computer', async () => {
    await link('mac-2', newKey());
    await endRelaySecrets(new Date(Date.now() + 60_000), home);
    const tries = [
      () => signed('mac-1', deps.challenges.mint('mac-1').challenge, newKey()),
      () =>
        signed('mac-1', deps.challenges.mint('mac-1').challenge, macKey, 'https://other.invalid'),
      // mac-1's key, over mac-2's challenge and id.
      () => signed('mac-2', deps.challenges.mint('mac-2').challenge, macKey),
    ];
    for (const request of tries) {
      expect(await answerRekey(request(), deps)).toEqual({ kind: 'refused' });
    }
  });

  it('is refused once its challenge has expired', async () => {
    const { challenge } = deps.challenges.mint('mac-1');
    now += REKEY_CHALLENGE_TTL_MS;
    expect(await answerRekey(signed('mac-1', challenge, macKey), deps)).toEqual({
      kind: 'refused',
    });
  });

  it('is refused for a computer the sign-out did not mark, or one it forgot', async () => {
    const otherKey = newKey();
    await link('mac-new', otherKey);
    const { challenge } = deps.challenges.mint('mac-new');
    expect(await answerRekey(signed('mac-new', challenge, otherKey), deps)).toEqual({
      kind: 'refused',
    });
    await endRelaySecrets(null, home);
    const again = deps.challenges.mint('mac-1').challenge;
    expect(await answerRekey(signed('mac-1', again, macKey), deps)).toEqual({ kind: 'refused' });
  });

  it('answers "busy, try again" when its spent challenges are full, then takes the re-key once they expire', async () => {
    let firstSpent = '';
    for (let i = 0; i < REKEY_SPENT_MAX; i++) {
      const theirs = deps.challenges.mint(`filler-${i}`).challenge;
      expect(deps.challenges.consume(`filler-${i}`, theirs)).toBe('ok');
      firstSpent ||= theirs;
    }
    const first = deps.challenges.mint('mac-1').challenge;
    expect(await answerRekey(signed('mac-1', first, macKey), deps)).toEqual({ kind: 'busy' });
    // Only the cap is "busy": a forged or spent challenge is still refused, as ever.
    const forged = randomBytes(32).toString('base64url');
    expect(await answerRekey(signed('mac-1', forged, macKey), deps)).toEqual({ kind: 'refused' });
    expect(deps.challenges.consume('filler-0', firstSpent)).toBe('invalid');
    now += REKEY_CHALLENGE_TTL_MS + 1000;
    const again = deps.challenges.mint('mac-1').challenge;
    expect(await answerRekey(signed('mac-1', again, macKey), deps)).toEqual({ kind: 'ok' });
  });
});
