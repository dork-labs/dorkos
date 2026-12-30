/**
 * The card limit (DOR-2956): a monthly limit per space on what teammates' turns may cost the
 * owner, none by default, counted from each turn's reported cost (or a fixed estimate), kept
 * across a restart, reset each month, and told to the owner once a month when reached.
 *
 * @vitest-environment node
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommunityRef } from '@dorkos/shared/community-adapter';
import type { CredentialStore } from '../../../core/credential-provider.js';
import { RemoteConnectionNotFoundError, RemoteConnectionStore } from '../connection-store.js';
import {
  TEAMMATE_SPEND_FILE,
  TEAMMATE_TURN_ESTIMATE_USD,
  TeammateSpend,
} from '../wake/teammate-spend.js';

function memoryCredentials(): CredentialStore {
  const secrets = new Map<string, string>();
  return {
    put: async (name, secret) => {
      secrets.set(name, secret);
      return `file:${name}`;
    },
    get: async (name) => secrets.get(name) ?? null,
    delete: async (name) => {
      secrets.delete(name);
    },
  };
}

const OWNER = 'owner-author';
const REF = 'remote_space' as CommunityRef;
const ACCESS = {
  state: 'verified' as const,
  effective: { read: true, post: true, enrollAgent: true, stream: true },
  lastKnown: {
    lifecycle: 'active' as const,
    capabilities: { read: true, post: true, enrollAgent: true, stream: true },
    verifiedAt: '2026-10-06T00:00:00.000Z',
  },
};

let directory: string;
let connections: RemoteConnectionStore;
const clock = { now: Date.parse('2026-10-17T12:00:00.000Z') };
const reached = vi.fn(async (_reached: unknown) => undefined);
const reset = vi.fn();

function spend() {
  return new TeammateSpend(directory, connections, { reached, reset }, () => clock.now);
}

const spendFile = () => join(directory, 'communities', 'remote', TEAMMATE_SPEND_FILE);

beforeEach(async () => {
  clock.now = Date.parse('2026-10-17T12:00:00.000Z');
  reached.mockReset();
  reached.mockImplementation(async () => undefined);
  reset.mockReset();
  directory = await mkdtemp(join(tmpdir(), 'teammate-spend-'));
  connections = new RemoteConnectionStore(directory, memoryCredentials());
  await connections.addPending(
    {
      ref: REF,
      ownerKey: OWNER,
      remoteCommunityId: 'community-1',
      label: 'DorkOS',
      pinnedOrigin: 'https://community.example',
      pairingId: 'pairing-1',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
    'verifier'
  );
  await connections.complete(REF, OWNER, 'remote-owner', 'token', ACCESS);
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('the monthly limit', () => {
  it('stops teammates waking agents once the month’s turns cost the limit', async () => {
    const counter = spend();
    await counter.setLimit(REF, OWNER, 1);
    await counter.record(REF, OWNER, 0.6);
    expect(counter.allows(REF, OWNER)).toBe(true);
    await counter.record(REF, OWNER, 0.4);
    expect(counter.allows(REF, OWNER)).toBe(false);
  });

  it('tells the owner once a month, and again for a new limit or a new month', async () => {
    const counter = spend();
    await counter.setLimit(REF, OWNER, 1);
    await counter.record(REF, OWNER, 1);
    await counter.record(REF, OWNER, 1);
    expect(reached).toHaveBeenCalledTimes(1);
    expect(reached).toHaveBeenCalledWith({
      ref: REF,
      ownerKey: OWNER,
      limitUsd: 1,
      month: '2026-10',
    });
    await counter.setLimit(REF, OWNER, 2);
    await counter.record(REF, OWNER, 0.5);
    expect(reached).toHaveBeenCalledTimes(2);
    clock.now = Date.parse('2026-11-01T00:00:01.000Z');
    expect(counter.allows(REF, OWNER)).toBe(true);
    await counter.record(REF, OWNER, 2);
    expect(reached).toHaveBeenCalledTimes(3);
  });

  it('puts what a turn really cost in place of what it was counted at', async () => {
    const counter = spend();
    const before = { costUsd: undefined, at: new Date(clock.now).toISOString() };
    await counter.record(REF, OWNER, undefined);
    await counter.record(REF, OWNER, 1);
    await counter.record(REF, OWNER, 0.05, { before });
    expect(await counter.summary(REF, OWNER)).toMatchObject({ spentUsd: 1.05, approximate: false });
    // Counted last month, told this one: nothing is taken from what others spent this month.
    clock.now = Date.parse('2026-11-02T12:00:00.000Z');
    await counter.record(REF, OWNER, 1);
    await counter.record(REF, OWNER, 0.05, { before });
    expect(await counter.summary(REF, OWNER)).toMatchObject({ spentUsd: 1.05, approximate: false });
  });

  it('keeps the limit and the month across a restart', async () => {
    const first = spend();
    await first.load();
    await first.setLimit(REF, OWNER, 1);
    await first.record(REF, OWNER, 1.5);
    const restarted = spend();
    // Read when it is made: the gate never answers before the file is read.
    expect(restarted.allows(REF, OWNER)).toBe(false);
    expect(await restarted.summary(REF, OWNER)).toMatchObject({
      monthlyLimitUsd: 1,
      spentUsd: 1.5,
    });
    expect(
      JSON.parse(
        await readFile(join(directory, 'communities', 'remote', TEAMMATE_SPEND_FILE), 'utf8')
      )
    ).toHaveProperty('limits');
  });

  it('belongs to its owner: another owner can neither read nor change it', async () => {
    const counter = spend();
    await expect(counter.summary(REF, 'someone-else')).rejects.toBeInstanceOf(
      RemoteConnectionNotFoundError
    );
    await expect(counter.setLimit(REF, 'someone-else', 5)).rejects.toBeInstanceOf(
      RemoteConnectionNotFoundError
    );
  });

  it('is forgotten with its connection', async () => {
    const counter = spend();
    await counter.setLimit(REF, OWNER, 1);
    await counter.record(REF, OWNER, 2);
    await connections.disconnect(REF, OWNER);
    await vi.waitFor(async () => {
      const file = JSON.parse(
        await readFile(join(directory, 'communities', 'remote', TEAMMATE_SPEND_FILE), 'utf8')
      );
      expect(file).toEqual({ limits: {}, months: {} });
    });
  });
});

describe('a file that can’t be read (review S1)', () => {
  it('is set aside, starts empty, blocks no space, tells the owner once, and takes a new limit', async () => {
    await mkdir(join(directory, 'communities', 'remote'), { recursive: true });
    await writeFile(spendFile(), '{"limits":{"x":0},"months":{}}'); // a $0 limit: unreadable
    const counter = spend();
    expect(reset).toHaveBeenCalledTimes(1);
    expect(counter.allows(REF, OWNER)).toBe(true);
    const files = await readdir(join(directory, 'communities', 'remote'));
    expect(files.some((name) => name.startsWith(`${TEAMMATE_SPEND_FILE}.corrupt-`))).toBe(true);
    await counter.setLimit(REF, OWNER, 2);
    expect((await counter.summary(REF, OWNER)).monthlyLimitUsd).toBe(2);
    expect(reset).toHaveBeenCalledTimes(1);
  });
});

describe('what a turn counts as', () => {
  it('counts a cost that is not a real amount at the estimate, marked approximate (review S2)', async () => {
    const counter = spend();
    for (const cost of [Number.NaN, Number.POSITIVE_INFINITY, -1])
      await counter.record(REF, OWNER, cost);
    expect(await counter.summary(REF, OWNER)).toMatchObject({
      spentUsd: 3 * TEAMMATE_TURN_ESTIMATE_USD,
      approximate: true,
    });
    // And the file still reads.
    expect(spend().allows(REF, OWNER)).toBe(true);
    expect(reset).not.toHaveBeenCalled();
  });
});

describe('telling the owner (review S4)', () => {
  it('records it as told only once the owner was told, and tries again next turn', async () => {
    const counter = spend();
    await counter.setLimit(REF, OWNER, 1);
    reached.mockRejectedValueOnce(new Error('notifications down'));
    await counter.record(REF, OWNER, 1);
    await counter.record(REF, OWNER, 0.1);
    await counter.record(REF, OWNER, 0.1);
    expect(reached).toHaveBeenCalledTimes(2);
  });
});
