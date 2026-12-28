/**
 * Who in a space may wake this install's agents (spec `official-community-space` D9): stored
 * per connection beside connections.json, owner-scoped, defaulting to today's behaviour, and
 * answered synchronously by the gate the live stream bridge asks.
 *
 * @vitest-environment node
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommunityRef } from '@dorkos/shared/community-adapter';
import type { CredentialStore } from '../../../core/credential-provider.js';
import { RemoteConnectionNotFoundError, RemoteConnectionStore } from '../connection-store.js';
import { RemoteWakePolicy } from '../wake/wake-policy.js';
import { readWakeAgentsFrom } from '../wake/wake-setting.js';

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
const OWNER_MEMBER = 'remote-owner-member';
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
let store: RemoteConnectionStore;

/** Pair one connection to the same space, as pairing does. */
async function pair(into: RemoteConnectionStore, ref: CommunityRef): Promise<void> {
  await into.addPending(
    {
      ref,
      ownerKey: OWNER,
      remoteCommunityId: 'community-1',
      label: 'Makers',
      pinnedOrigin: 'https://community.example',
      pairingId: 'pairing-1',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
    'verifier'
  );
  await into.complete(ref, OWNER, OWNER_MEMBER, 'token', ACCESS);
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'wake-agents-from-'));
  store = new RemoteConnectionStore(directory, memoryCredentials());
  await pair(store, REF);
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('the stored setting', () => {
  it('belongs to its owner: another owner can neither read nor change it', async () => {
    await expect(readWakeAgentsFrom(store, REF, 'someone-else')).rejects.toBeInstanceOf(
      RemoteConnectionNotFoundError
    );
    await expect(store.setWakeAgentsFrom(REF, 'someone-else', 'members')).rejects.toBeInstanceOf(
      RemoteConnectionNotFoundError
    );
  });

  it('is forgotten when the connection is', async () => {
    await store.setWakeAgentsFrom(REF, OWNER, 'me');
    await store.disconnect(REF, OWNER);
    const wake = await readFile(
      join(directory, 'communities', 'remote', 'wake-agents-from.json'),
      'utf8'
    );
    expect(JSON.parse(wake)).toEqual({});
  });
});

describe('the gate the live stream asks', () => {
  it('with "members", wakes for anyone in the space', async () => {
    const policy = new RemoteWakePolicy(store);
    await policy.reload();
    expect(policy.wakes(REF, OWNER, 'remote-stranger')).toBe(true);
  });

  it('with "me", wakes only for the owner’s own account, from the moment it is set', async () => {
    const policy = new RemoteWakePolicy(store);
    await policy.reload();

    await policy.set(REF, OWNER, 'me');

    expect(policy.wakes(REF, OWNER, 'remote-stranger')).toBe(false);
    expect(policy.wakes(REF, OWNER, OWNER_MEMBER)).toBe(true);
  });

  it('knows the owner’s own account from everyone else in the space (DOR-2955)', async () => {
    const policy = new RemoteWakePolicy(store);
    expect(policy.isOwnerPost(REF, OWNER, OWNER_MEMBER)).toBe(false);
    await policy.reload();

    expect(policy.isOwnerPost(REF, OWNER, OWNER_MEMBER)).toBe(true);
    expect(policy.isOwnerPost(REF, OWNER, 'remote-stranger')).toBe(false);
    expect(policy.isOwnerPost(REF, 'someone-else', OWNER_MEMBER)).toBe(false);
    expect(policy.isOwnerPost('remote_other' as CommunityRef, OWNER, OWNER_MEMBER)).toBe(false);
  });
});

describe('the gate when a read fails', () => {
  it('gives up after the last retry and keeps waking nobody', async () => {
    const read = vi.spyOn(store, 'wakeSettings').mockRejectedValue(new Error('gone'));
    const policy = new RemoteWakePolicy(store, [0, 0]);

    await policy.reload();

    expect(read).toHaveBeenCalledTimes(3);
    expect(policy.wakes(REF, OWNER, OWNER_MEMBER)).toBe(false);
  });

  it('keeps a good answer when a newer read fails, even if the good one finishes last', async () => {
    const real = store.wakeSettings.bind(store);
    await store.setWakeAgentsFrom(REF, OWNER, 'me');
    let finishOlder!: () => void;
    vi.spyOn(store, 'wakeSettings')
      .mockImplementationOnce(async () => {
        const settings = await real();
        await new Promise<void>((resolve) => (finishOlder = resolve));
        return settings;
      })
      .mockRejectedValueOnce(new Error('disk busy'));
    const policy = new RemoteWakePolicy(store, []);

    const older = policy.reload();
    await vi.waitFor(() => expect(finishOlder).toBeDefined());
    await policy.reload();
    finishOlder();
    await older;

    expect(policy.wakes(REF, OWNER, 'remote-stranger')).toBe(false);
    expect(policy.wakes(REF, OWNER, OWNER_MEMBER)).toBe(true);
  });

  it('applies a tightening at once even when the read after it fails', async () => {
    const policy = new RemoteWakePolicy(store, []);
    await policy.reload();
    vi.spyOn(store, 'wakeSettings').mockRejectedValue(new Error('disk busy'));

    await policy.set(REF, OWNER, 'me');

    expect(policy.wakes(REF, OWNER, 'remote-stranger')).toBe(false);
    expect(policy.wakes(REF, OWNER, OWNER_MEMBER)).toBe(true);
  });
});

describe('the gate when the setting file is damaged', () => {
  const wakeFile = () => join(directory, 'communities', 'remote', 'wake-agents-from.json');

  it('keeps its last answer rather than reading a damaged file as "members"', async () => {
    await store.setWakeAgentsFrom(REF, OWNER, 'me');
    const policy = new RemoteWakePolicy(store, []);
    await policy.reload();
    await writeFile(wakeFile(), '{ not json');

    await policy.reload();

    expect(policy.wakes(REF, OWNER, 'remote-stranger')).toBe(false);
  });

  it('refuses to write over a damaged file, so no other space loses its "me"', async () => {
    await store.setWakeAgentsFrom(REF, OWNER, 'me');
    await writeFile(wakeFile(), '{ not json');

    await expect(store.setWakeAgentsFrom(REF, OWNER, 'members')).rejects.toThrow();
    expect(await readFile(wakeFile(), 'utf8')).toBe('{ not json');
  });
});

describe('the gate when a change races a reload', () => {
  it('never lets a read that started before the change put the old answer back', async () => {
    const real = store.wakeSettings.bind(store);
    const policy = new RemoteWakePolicy(store, []);
    await policy.reload();
    let finishOlder!: () => void;
    vi.spyOn(store, 'wakeSettings')
      .mockImplementationOnce(async () => {
        const settings = await real();
        await new Promise<void>((resolve) => (finishOlder = resolve));
        return settings;
      })
      .mockRejectedValueOnce(new Error('disk busy'));

    const older = policy.reload();
    await vi.waitFor(() => expect(finishOlder).toBeDefined());
    await policy.set(REF, OWNER, 'me');
    finishOlder();
    await older;

    expect(policy.wakes(REF, OWNER, 'remote-stranger')).toBe(false);
  });
});

describe('the official space’s setting, saved as the owner’s choice', () => {
  const STRANGER = 'remote-stranger';
  /** Whether the configured link names this space. */
  let named: boolean;
  let official: RemoteConnectionStore;
  let policy: RemoteWakePolicy;

  /** What is saved for a connection, whatever the default is. */
  const saved = async (ref: CommunityRef) =>
    (await official.wakeSettings()).find((setting) => setting.ref === ref)?.chosen;

  beforeEach(() => {
    named = true;
    // A second store on the folder the first one paired in, as after a restart.
    official = new RemoteConnectionStore(directory, memoryCredentials(), () => named);
    policy = new RemoteWakePolicy(official, [], () => (named ? 'me' : 'members'));
  });

  it('is saved for a connection made before this start, and holds after the link is cleared', async () => {
    // An older read still on its way must not undo it, and the read after it may fail.
    await policy.reload();
    const real = official.wakeSettings.bind(official);
    let finishOlder!: () => void;
    const reads = vi
      .spyOn(official, 'wakeSettings')
      .mockImplementationOnce(async () => {
        const settings = await real();
        await new Promise<void>((resolve) => (finishOlder = resolve));
        return settings;
      })
      .mockRejectedValueOnce(new Error('disk busy'));
    const older = policy.reload();
    await vi.waitFor(() => expect(finishOlder).toBeDefined());

    await policy.saveOfficialChoices();
    finishOlder();
    await older;
    reads.mockRestore();
    named = false;

    expect(policy.wakes(REF, OWNER, STRANGER)).toBe(false);
    expect(policy.wakes(REF, OWNER, OWNER_MEMBER)).toBe(true);
    expect(await readWakeAgentsFrom(official, REF, OWNER)).toBe('me');
  });

  it('is marked as saved by DorkOS until the owner picks, even the same value', async () => {
    expect(await policy.setByDorkos(REF, OWNER)).toBe(false);
    await policy.saveOfficialChoices();
    expect(await policy.setByDorkos(REF, OWNER)).toBe(true);
    await policy.set(REF, OWNER, 'me');
    expect(await policy.setByDorkos(REF, OWNER)).toBe(false);
    await policy.saveOfficialChoices();
    expect(await policy.setByDorkos(REF, OWNER)).toBe(false);
  });

  it('leaves a saved choice as it is', async () => {
    await official.setWakeAgentsFrom(REF, OWNER, 'members');
    await policy.saveOfficialChoices();
    expect(await saved(REF)).toBe('members');
    await policy.reload();
    expect(policy.wakes(REF, OWNER, STRANGER)).toBe(true);
  });

  it.each(['before', 'after'] as const)(
    'keeps a pick the owner makes at the same moment, just %s the save',
    async (order) => {
      await policy.reload();
      const pick = () => policy.set(REF, OWNER, 'members');
      const save = () => policy.saveOfficialChoices();
      await Promise.all(order === 'before' ? [pick(), save()] : [save(), pick()]);

      expect(await saved(REF)).toBe('members');
      expect(await policy.setByDorkos(REF, OWNER)).toBe(false);
      expect(policy.wakes(REF, OWNER, STRANGER)).toBe(true);
    }
  );

  it('is saved again after a disconnect and a new pairing', async () => {
    await official.setWakeAgentsFrom(REF, OWNER, 'members');
    await official.disconnect(REF, OWNER);
    const again = 'remote_again' as CommunityRef;
    await pair(official, again);
    await vi.waitFor(async () => expect(await saved(again)).toBe('me'));
  });

  it('never fails startup or a pairing when it can’t be saved', async () => {
    vi.spyOn(official, 'saveOfficialWakeChoices').mockRejectedValue(new Error('disk full'));
    await expect(policy.saveOfficialChoices()).resolves.toBeUndefined();
    await expect(pair(official, 'remote_again' as CommunityRef)).resolves.toBeUndefined();
  });
});
