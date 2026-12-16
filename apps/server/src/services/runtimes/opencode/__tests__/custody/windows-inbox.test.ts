import { mkdirSync, rmdirSync, statSync } from 'node:fs';
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { WindowsInboxAddon } from '@dorkos/test-utils/run-custody/windows-inbox-artifact';
import { inboxFilename } from './inbox-backend.js';
import { openCustodyGeneration } from './run-main.js';
import { acquireWorkerCustody } from './worker.js';
import { createWindowsCustodyInboxes } from './windows-inbox.js';

function held() {
  let release!: () => void;
  const promise = new Promise<void>((done) => {
    release = done;
  });
  return { promise, release };
}

/** Script the unavailable OS addon while retaining real directory enumeration. */
function fixtureAddon(beforeRecordingReply?: () => Promise<void>) {
  const paths = new WeakMap<object, string>();
  const owners = new WeakSet<object>();
  const events: string[] = [];
  const beforeRequest = vi.fn(async () => {});
  const heldPath = (lease: object, owner = false) => {
    const path = paths.get(lease);
    if (!path || (owner && !owners.has(lease))) throw new Error('No matching fixture lease');
    return path;
  };
  function open(path: string, owner: boolean) {
    expect(statSync(path).isDirectory()).toBe(true);
    const lease = {};
    paths.set(lease, path);
    if (owner) owners.add(lease);
    events.push(owner ? 'main opened' : 'worker opened');
    return lease;
  }
  function close(lease: object) {
    events.push(owners.has(lease) ? 'main closed' : 'worker closed');
    paths.delete(lease);
  }
  async function optional<T>(work: () => Promise<T>): Promise<T | undefined> {
    try {
      return await work();
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return;
      throw error;
    }
  }
  const addon: WindowsInboxAddon = {
    create(path) {
      mkdirSync(path);
      return open(path, true);
    },
    open: (path) => open(path, false),
    verify(lease, path) {
      expect(heldPath(lease, true)).toBe(path);
      expect(statSync(path).isDirectory()).toBe(true);
    },
    close,
    removeEmpty(lease) {
      rmdirSync(heldPath(lease, true));
      close(lease);
    },
    async writeRecord(lease, kind, id, bytes) {
      expect(owners.has(lease)).toBe(kind === 'reply');
      if (kind === 'request') await beforeRequest();
      if (kind === 'cancel') events.push('cancel started');
      await writeFile(join(heldPath(lease), inboxFilename(kind, id)), bytes, { flag: 'wx' });
      if (kind === 'reply' && beforeRecordingReply) await beforeRecordingReply();
      events.push(kind + ' written');
    },
    async claimRecord(lease, kind, id) {
      const file = join(heldPath(lease, true), inboxFilename(kind, id));
      const bytes = await optional(() => readFile(file));
      if (bytes) await unlink(file);
      return bytes;
    },
    readReply(lease, id) {
      return optional(() => readFile(join(heldPath(lease), inboxFilename('reply', id))));
    },
    async replaceReadyReply(lease, id, expected, bytes) {
      const file = join(heldPath(lease, true), inboxFilename('reply', id));
      expect(await readFile(file)).toEqual(expected);
      await writeFile(file, bytes);
    },
    async removeReply(lease, id) {
      await optional(() => unlink(join(heldPath(lease, true), inboxFilename('reply', id))));
    },
  };
  return { addon, events, beforeRequest };
}

async function fixture(run: (parent: string) => Promise<void>) {
  const parent = await mkdtemp(join(tmpdir(), 'dorkos-windows-metadata-'));
  try {
    await run(parent);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}

it('exchanges opaque broker metadata through independent Windows leases', async () => {
  await fixture(async (parent) => {
    const replyRecorded = held();
    const { addon, events } = fixtureAddon(() => replyRecorded.promise);
    const inboxes = createWindowsCustodyInboxes(addon);
    const scopeConnected = held();
    const scopeEnded = held();
    const closeMain = vi.fn();
    const open = vi.fn(async () => ({
      connection: { endpointId: '11'.repeat(16), token: '22'.repeat(32) },
      closeMain,
      join: async () => 'closed' as const,
      scopeConnected: scopeConnected.promise,
      scopeEnded: scopeEnded.promise,
    }));
    const generation = await openCustodyGeneration(parent, '33'.repeat(16), open, inboxes);
    try {
      const connect = vi.fn(async () => {
        scopeConnected.release();
        return { close: scopeEnded.release };
      });
      const loadInboxes = vi.fn(async () => inboxes);
      const options = {
        provided: generation.provided,
        signal: new AbortController().signal,
        deadline: Date.now() + 10_000,
        loadInboxes,
        connect,
      };
      await expect(acquireWorkerCustody({ ...options, admitted: false })).rejects.toThrow(/gate/);
      expect(loadInboxes).not.toHaveBeenCalled();
      expect(events).toEqual(['main opened']);
      const selecting = held();
      const controller = new AbortController();
      const abandoned = acquireWorkerCustody({
        ...options,
        admitted: true,
        signal: controller.signal,
        loadInboxes: async () => {
          await selecting.promise;
          return inboxes;
        },
      });
      controller.abort();
      selecting.release();
      await expect(abandoned).rejects.toThrow(/owner expired/);
      expect(events).toEqual(['main opened']);
      const worker = await acquireWorkerCustody({ ...options, admitted: true });
      expect(loadInboxes).toHaveBeenCalledOnce();
      // The worker can read the reply before the writer records completion.
      await worker.close();
      replyRecorded.release();
      await vi.waitFor(() => expect(closeMain).toHaveBeenCalledOnce());
      expect(open).toHaveBeenCalledOnce();
      expect(connect).toHaveBeenCalledExactlyOnceWith(
        { endpointId: '11'.repeat(16), token: '22'.repeat(32) },
        expect.any(AbortSignal)
      );
    } finally {
      replyRecorded.release();
      expect(await generation.stop()).toBe('closed');
    }
    expect(events).toEqual([
      'main opened',
      'worker opened',
      'request written',
      'cancel started',
      'cancel written',
      'worker closed',
      'reply written',
      'main closed',
    ]);
  });
});

it('publishes the cancel after a pending native request and closes the worker lease', async () => {
  await fixture(async (parent) => {
    const { addon, events, beforeRequest } = fixtureAddon();
    const inboxes = createWindowsCustodyInboxes(addon);
    const main = await inboxes.create(parent);
    const pending = held();
    const controller = new AbortController();
    const open = vi.fn();
    beforeRequest.mockImplementation(() => pending.promise);
    const worker = acquireWorkerCustody({
      admitted: true,
      provided: {
        kind: 'available',
        run: {
          version: 1,
          runId: '11'.repeat(16),
          generation: '22'.repeat(16),
          capability: '33'.repeat(32),
        },
        inbox: main.path,
      },
      signal: controller.signal,
      deadline: Date.now() + 10_000,
      inboxes,
      connect: open,
    });
    try {
      await vi.waitFor(() => expect(beforeRequest).toHaveBeenCalledOnce());
      controller.abort();
      // Native publication is already pending. The cancel cannot pass it.
      await Promise.resolve();
      expect(events).toEqual(['main opened', 'worker opened']);
      pending.release();
      await expect(worker).rejects.toThrow(/owner expired/);
      expect(events).toEqual([
        'main opened',
        'worker opened',
        'request written',
        'cancel started',
        'cancel written',
        'worker closed',
      ]);
      expect(open).not.toHaveBeenCalled();
    } finally {
      pending.release();
      await worker.catch(() => undefined);
      try {
        await main.remove(Date.now() + 5_000);
      } finally {
        await main.close();
      }
    }
  });
});

it('requires checked empty removal and preserves an unrelated fixture entry', async () => {
  await fixture(async (parent) => {
    const { addon } = fixtureAddon();
    const main = await createWindowsCustodyInboxes(addon).create(parent);
    const unrelated = join(main.path, 'fixture-note.txt');
    try {
      await writeFile(unrelated, 'fixture');
      await expect(main.remove(Date.now() + 5_000)).rejects.toThrow();
      expect(await readFile(unrelated, 'utf8')).toBe('fixture');
    } finally {
      await main.close();
    }
  });
});
