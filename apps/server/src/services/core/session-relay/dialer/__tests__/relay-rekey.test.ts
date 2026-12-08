/**
 * This computer re-keying with its hub (`relay-rekey.ts`), end to end against
 * the hub's real routes, computer store and challenges: a computer the hub
 * marked takes a secret its hub knows, a lost answer costs a retry and never
 * the link, and one the hub forgot keeps its pin and is told to link again.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { RELAY_REKEY_CHALLENGE_PATH, RELAY_REKEY_PATH } from '@dorkos/shared/wire/rekey';
import type { ApiEnv } from '../../../../../http/api-chain.js';
import { createHubRekeyRoutes } from '../../../../../routes/hub-rekey.js';
import {
  endRelaySecrets,
  findComputerBySecret,
  readLinkedComputers,
  rekeyLinkedComputer,
  relaySecretHash,
  storeLinkedComputer,
} from '../../../hub-relay/computer-store.js';
import { RekeyChallengeBook } from '../../../hub-relay/computer-rekey.js';
import { verifyByRawKey } from '../../link-signature.js';
import { pinnableKey } from '../../channel.js';
import { computerSigningKey, readRelayPin, writeRelayPin, type RelayPin } from '../../pin-store.js';
import { rekeyWithHub, rekeyWithHubOnce, resetRelayRekeyForTests } from '../relay-rekey.js';

const HUB = 'https://hub-1.example.invalid';

let hubHome: string;
let macHome: string;
let oldSecret: string;
let pin: RelayPin;
/** Every path the computer asked the hub for, in order. */
let asked: string[];

/** The hub's re-key routes over its own store, reached by `fetch`. */
function hubFetch(
  around: (path: string, answer: () => Promise<Response>) => Promise<Response> = (_p, a) => a()
): typeof fetch {
  const app = new Hono<ApiEnv>();
  app.use('*', async (c, next) => {
    c.set('body', await c.req.json().catch(() => undefined));
    await next();
  });
  app.route(
    '/api/hub',
    createHubRekeyRoutes(
      {
        servingOrigin: () => HUB,
        challenges: new RekeyChallengeBook(),
        pinnedKeyToRekey: (id, hash) => {
          const row = readLinkedComputers(hubHome).find((c) => c.computerId === id);
          return row && (row.rekeyNeeded || row.secretHash === hash) ? row.computerKey : null;
        },
        rekey: (id, hash) => rekeyLinkedComputer(id, hash, hubHome),
        verify: verifyByRawKey,
      },
      () => true
    )
  );
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    expect(url.origin).toBe(HUB);
    asked.push(url.pathname);
    return around(url.pathname, async () => app.request(url.pathname, init));
  }) as typeof fetch;
}

const marked = () => endRelaySecrets(new Date(Date.now() + 60_000), hubHome);

beforeEach(async () => {
  resetRelayRekeyForTests();
  asked = [];
  hubHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-rekey-hub-'));
  macHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-rekey-mac-'));
  oldSecret = randomBytes(32).toString('base64url');
  pin = {
    v: 3,
    role: 'computer',
    dialPath: '/api/relay/computer',
    linkedVia: 'https',
    computerId: 'mac-1',
    hubOrigin: HUB,
    hubKey: randomBytes(32).toString('base64url'),
    relaySecret: oldSecret,
    pinnedAt: '2026-11-01T09:00:00.000Z',
    computerName: 'Studio Mac',
    level: 'chat',
    paused: false,
  };
  await writeRelayPin(pin, macHome);
  await storeLinkedComputer(
    {
      computerId: 'mac-1',
      secretHash: relaySecretHash(oldSecret),
      computerKey: pinnableKey(computerSigningKey(macHome)),
      role: 'computer',
      linkedVia: 'https',
    },
    hubHome
  );
});

afterEach(() => {
  fs.rmSync(hubHome, { recursive: true, force: true });
  fs.rmSync(macHome, { recursive: true, force: true });
});

const deps = (fetchFn: typeof fetch = hubFetch()) => ({ dorkHome: macHome, fetch: fetchFn });

describe('re-keying with the hub', () => {
  it('takes a secret its hub knows, once the hub has marked it', async () => {
    await marked();
    expect(await rekeyWithHub('asked', deps())).toBe('rekeyed');
    const newSecret = readRelayPin(macHome)?.relaySecret ?? '';
    expect(newSecret).not.toBe(oldSecret);
    expect(findComputerBySecret(newSecret, hubHome)?.rekeyNeeded).toBeUndefined();
    expect(findComputerBySecret(oldSecret, hubHome)).toBeNull();
  });

  it('keeps the link when the answer is lost: the next refusal finishes it', async () => {
    await marked();
    const lost = hubFetch(async (p, answer) => {
      const res = await answer();
      if (p === RELAY_REKEY_PATH) throw new TypeError('connection reset');
      return res;
    });
    expect(await rekeyWithHub('asked', deps(lost))).toBe('unreachable');
    // The hub took the new secret; this computer still dials with the old one.
    expect(readRelayPin(macHome)?.relaySecret).toBe(oldSecret);
    expect(findComputerBySecret(oldSecret, hubHome)).toBeNull();

    expect(await rekeyWithHub('unknown-secret', deps())).toBe('rekeyed');
    const newSecret = readRelayPin(macHome)?.relaySecret ?? '';
    expect(findComputerBySecret(newSecret, hubHome)?.computerId).toBe('mac-1');
  });

  it('retries with the same secret when the hub could not be reached', async () => {
    await marked();
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    expect(await rekeyWithHub('asked', deps(down))).toBe('unreachable');
    expect(await rekeyWithHub('asked', deps())).toBe('rekeyed');
  });

  it('keeps its pin when the hub forgot it, and does not ask again', async () => {
    await endRelaySecrets(null, hubHome);
    expect(await rekeyWithHub('asked', deps())).toBe('refused');
    expect(readRelayPin(macHome)?.relaySecret).toBe(oldSecret);
    asked = [];
    expect(await rekeyWithHub('asked', deps())).toBe('refused');
    expect(asked).toEqual([]);
  });

  it('asks nothing on a plain refusal with no re-key pending', async () => {
    expect(await rekeyWithHub('unknown-secret', deps())).toBe('nothing');
    expect(asked).toEqual([]);
  });

  it('leaves a pin linked again meanwhile as it is', async () => {
    await marked();
    const relinked = { ...pin, relaySecret: randomBytes(32).toString('base64url') };
    const meanwhile = hubFetch(async (p, answer) => {
      if (p === RELAY_REKEY_PATH) await writeRelayPin(relinked, macHome);
      return answer();
    });
    expect(await rekeyWithHub('asked', deps(meanwhile))).toBe('nothing');
    expect(readRelayPin(macHome)?.relaySecret).toBe(relinked.relaySecret);
  });

  it('never follows a redirect away from the pinned hub', async () => {
    await marked();
    const moved = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://elsewhere.invalid/' },
      })) as typeof fetch;
    expect(await rekeyWithHub('asked', deps(moved))).toBe('unreachable');
    expect(readRelayPin(macHome)?.relaySecret).toBe(oldSecret);
  });

  it('runs one re-key at a time, however many refusals arrive together', async () => {
    await marked();
    const fetchFn = hubFetch();
    const [a, b] = await Promise.all([
      rekeyWithHubOnce('asked', deps(fetchFn)),
      rekeyWithHubOnce('asked', deps(fetchFn)),
    ]);
    expect([a, b]).toEqual(['rekeyed', 'rekeyed']);
    expect(asked.filter((p) => p === RELAY_REKEY_CHALLENGE_PATH)).toHaveLength(1);
  });
});
