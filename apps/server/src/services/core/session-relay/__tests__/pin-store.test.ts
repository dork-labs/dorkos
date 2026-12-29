/**
 * @vitest-environment node
 *
 * What a computer keeps to reach its own hub: the pin and its signing key,
 * owner-only files in the data folder. A format 2 pin reads as before: a
 * computer dialing its hub's `/api/relay/computer` over https (step W2).
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../lib/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  clearRelayPin,
  computerPublicKey,
  computerSigningKey,
  readRelayPin,
  updateRelayPin,
  writeRelayPin,
  type RelayPin,
} from '../pin-store.js';
import { pinnableKey } from '../channel.js';

let home: string;

const PIN: RelayPin = {
  v: 3,
  role: 'agent-computer',
  dialPath: '/relay/computer',
  linkedVia: 'https',
  computerId: 'computer-1',
  hubOrigin: 'https://dalton.hub.example.test',
  hubKey: randomBytes(32).toString('base64url'),
  relaySecret: randomBytes(32).toString('base64url'),
  pinnedAt: '2026-10-16T21:00:00.000Z',
  computerName: 'Studio Mac',
  level: 'chat',
  paused: false,
};

describe('an agent computer’s data folder', () => {
  const OTHER = randomBytes(32).toString('base64url');
  const pinFile = () => path.join(home, 'session-relay', 'pin.json');
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-relay-pin-'));
  });
  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('links to its home again after an unlink, at a new address and with a new secret', async () => {
    await writeRelayPin(PIN, home);
    clearRelayPin(home);
    const again = {
      ...PIN,
      hubOrigin: 'https://moved.hub.example.test',
      relaySecret: randomBytes(32).toString('base64url'),
    };
    await writeRelayPin(again, home);
    expect(readRelayPin(home)).toEqual(again);
  });

  it('takes no other home, whether the link is made or a pin file is put there', async () => {
    await writeRelayPin(PIN, home);
    clearRelayPin(home);
    await expect(writeRelayPin({ ...PIN, hubKey: OTHER }, home)).rejects.toThrow('another DorkOS');
    expect(fs.existsSync(pinFile())).toBe(false);
    fs.writeFileSync(pinFile(), JSON.stringify({ ...PIN, hubKey: OTHER }));
    expect(readRelayPin(home)).toBeNull();
  });

  it('keeps the home of a pin saved before folders had one', async () => {
    fs.mkdirSync(path.dirname(pinFile()), { recursive: true });
    fs.writeFileSync(pinFile(), JSON.stringify(PIN));
    expect(readRelayPin(home)).toEqual(PIN);
    clearRelayPin(home);
    await expect(writeRelayPin({ ...PIN, hubKey: OTHER }, home)).rejects.toThrow('another DorkOS');
  });

  it.each([
    ['once its home is saved', true],
    ['before its home could be saved', false],
  ])('keeps its link while nothing can be written there, %s', async (_when, settled) => {
    await writeRelayPin(PIN, home);
    const folder = path.dirname(pinFile());
    const homeKey = path.join(folder, 'home-key');
    if (!settled) fs.rmSync(homeKey);
    fs.chmodSync(folder, 0o500);
    try {
      expect(readRelayPin(home)).toEqual(PIN);
      expect(fs.existsSync(homeKey)).toBe(settled);
      if (settled) {
        fs.writeFileSync(pinFile(), JSON.stringify({ ...PIN, hubKey: OTHER }));
        expect(readRelayPin(home)).toBeNull();
        fs.writeFileSync(pinFile(), JSON.stringify(PIN));
      }
    } finally {
      fs.chmodSync(folder, 0o700);
    }
    await expect(writeRelayPin({ ...PIN, hubKey: OTHER }, home)).rejects.toThrow('another DorkOS');
    expect(readRelayPin(home)).toEqual(PIN);
  });

  it('is linked to no other home as a person’s own computer either', async () => {
    await writeRelayPin(PIN, home);
    clearRelayPin(home);
    const own = { ...PIN, role: 'computer', hubKey: OTHER } as const;
    await expect(writeRelayPin(own, home)).rejects.toThrow('another DorkOS');
  });

  it('is tied to nobody on a person’s own computer, which may change hubs', async () => {
    await writeRelayPin({ ...PIN, role: 'computer' }, home);
    clearRelayPin(home);
    await writeRelayPin({ ...PIN, role: 'computer', hubKey: OTHER }, home);
    expect(readRelayPin(home)?.hubKey).toBe(OTHER);
  });
});

describe('the relay pin', () => {
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-relay-pin-'));
  });
  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('is absent until the owner pins a hub', () => {
    expect(readRelayPin(home)).toBeNull();
  });

  it('round-trips, in an owner-only file', async () => {
    await writeRelayPin(PIN, home);
    expect(readRelayPin(home)).toEqual(PIN);
    const file = path.join(home, 'session-relay', 'pin.json');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it.each([
    ['http://dalton.hub.example.test'],
    ['https://dalton.hub.example.test/path'],
    ['https://dalton.hub.example.test/'],
    ['https://user@dalton.hub.example.test'],
  ])('refuses to pin %s: only a bare https origin', async (hubOrigin) => {
    await expect(writeRelayPin({ ...PIN, hubOrigin }, home)).rejects.toThrow();
  });

  it('stays off, rather than dialing, when the file does not parse', async () => {
    await writeRelayPin(PIN, home);
    // Complete in every field but one: a plain-http origin.
    fs.writeFileSync(
      path.join(home, 'session-relay', 'pin.json'),
      JSON.stringify({ ...PIN, hubOrigin: 'http://dalton.hub.example.test' })
    );
    expect(readRelayPin(home)).toBeNull();
  });

  it('reads a format-1 pin as no pin, so the owner links again', () => {
    const { computerName: _n, level: _l, paused: _p, ...v1 } = PIN;
    fs.mkdirSync(path.join(home, 'session-relay'), { recursive: true });
    fs.writeFileSync(path.join(home, 'session-relay', 'pin.json'), JSON.stringify({ ...v1, v: 1 }));
    expect(readRelayPin(home)).toBeNull();
  });

  it('reads a format-2 pin as before, and writes it back as format 3', async () => {
    const { role: _r, dialPath: _d, linkedVia: _l, ...rest } = PIN;
    const v2 = { ...rest, v: 2 };
    const file = path.join(home, 'session-relay', 'pin.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(v2));
    const asBefore = {
      ...rest,
      v: 3,
      role: 'computer',
      dialPath: '/api/relay/computer',
      linkedVia: 'https',
      linkedOver: 'v1',
    };
    expect(readRelayPin(home)).toEqual(asBefore);

    await updateRelayPin({ paused: true }, home);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ ...asBefore, paused: true });
    // A format-2 pin never carries a role: one that does is no pin at all.
    fs.writeFileSync(file, JSON.stringify({ ...v2, role: 'agent-computer' }));
    expect(readRelayPin(home)).toBeNull();
  });

  it('refuses a pin saying an agent computer linked over v1: only a computer can', async () => {
    await expect(writeRelayPin({ ...PIN, linkedOver: 'v1' }, home)).rejects.toThrow();
    await writeRelayPin({ ...PIN, role: 'computer', linkedOver: 'v1' }, home);
    expect(readRelayPin(home)?.linkedOver).toBe('v1');
  });

  it('refuses to pin a path to dial that is not one of the two', async () => {
    await expect(
      writeRelayPin({ ...PIN, dialPath: '/elsewhere' as never }, home)
    ).rejects.toThrow();
  });

  it('takes a plain http origin only as its signed pipe allows (H10)', async () => {
    const forward = { ...PIN, linkedVia: 'ssh-forward' as const };
    await expect(
      writeRelayPin({ ...PIN, hubOrigin: 'http://127.0.0.1:41000' }, home)
    ).rejects.toThrow();
    await writeRelayPin({ ...forward, hubOrigin: 'http://127.0.0.1:41000' }, home);
    expect(readRelayPin(home)?.hubOrigin).toBe('http://127.0.0.1:41000');
    await expect(
      writeRelayPin({ ...forward, hubOrigin: 'http://10.0.0.5:41000' }, home)
    ).rejects.toThrow();
    // A file edited to name another address reads as no pin: nothing is dialled.
    const file = path.join(home, 'session-relay', 'pin.json');
    const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as RelayPin;
    fs.writeFileSync(file, JSON.stringify({ ...stored, hubOrigin: 'http://evil.test:41000' }));
    expect(readRelayPin(home)).toBeNull();
  });

  it('starts at Chat and unpaused when a writer leaves both out', async () => {
    const { level: _l, paused: _p, ...bare } = PIN;
    await writeRelayPin(bare, home);
    expect(readRelayPin(home)).toMatchObject({ level: 'chat', paused: false });
  });

  it('keeps the hub owner’s account when the hub named one', async () => {
    const owned = { ...PIN, issuer: 'https://accounts.dorkos.test', accountId: 'acct_1' };
    await writeRelayPin(owned, home);
    expect(readRelayPin(home)).toEqual(owned);
  });

  it('changes the level and the pause in place, and nothing else', async () => {
    await writeRelayPin(PIN, home);
    expect(await updateRelayPin({ level: 'full', paused: true }, home)).toEqual({
      ...PIN,
      level: 'full',
      paused: true,
    });
    expect(readRelayPin(home)).toEqual({ ...PIN, level: 'full', paused: true });
    const file = path.join(home, 'session-relay', 'pin.json');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it('changes nothing when there is no pin', async () => {
    expect(await updateRelayPin({ paused: true }, home)).toBeNull();
    expect(readRelayPin(home)).toBeNull();
  });

  it('is forgotten at once, with no network involved, and closes an open connection', async () => {
    await writeRelayPin(PIN, home);
    const close = vi.fn();
    clearRelayPin(home, close);
    expect(readRelayPin(home)).toBeNull();
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('the computer key', () => {
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-relay-key-'));
  });
  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('is made once, kept owner-only, and stays the same', () => {
    const first = computerPublicKey(home);
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(computerPublicKey(home)).toBe(first);
    expect(pinnableKey(computerSigningKey(home))).toBe(first);
    const file = path.join(home, 'session-relay', 'computer-key.pem');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it('survives forgetting the pin, so linking again keeps the same identity', async () => {
    const key = computerPublicKey(home);
    await writeRelayPin(PIN, home);
    clearRelayPin(home);
    expect(computerPublicKey(home)).toBe(key);
  });
});
