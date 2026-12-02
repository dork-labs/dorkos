/** Windows broker metadata. Loading this module starts no native work. */
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import type { Dir } from 'node:fs';
import { lstat, opendir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { WindowsInboxAddon } from '@dorkos/test-utils/run-custody/windows-inbox-artifact';
import { parseInboxRecord, type CustodyInboxes, type MainInbox } from './inbox-backend.js';

async function publish(
  signal: AbortSignal,
  write: () => Promise<void>,
  withdraw?: () => Promise<void>
) {
  if (signal.aborted) return false;
  await write();
  if (!signal.aborted) return true;
  await withdraw?.();
  return false;
}

async function requireRemoved(path: string) {
  try {
    await lstat(path);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error('Windows custody directory removal could not be confirmed');
}

function mainInbox(addon: WindowsInboxAddon, path: string): MainInbox {
  const lease = addon.create(path);
  let cursor: Dir | undefined;
  let scanning = false;
  let closed = false;

  async function closeCursor() {
    const dir = cursor;
    cursor = undefined;
    await dir?.close();
  }

  async function nextEntry() {
    cursor ??= await opendir(path);
    const entry = await cursor.read();
    if (!entry) await closeCursor();
    return entry;
  }

  function closeLease() {
    if (closed) return;
    addon.close(lease);
    closed = true;
  }

  const removeReply = (id: string) => addon.removeReply(lease, id);
  return {
    path,
    write(kind, id, bytes, signal) {
      return publish(
        signal,
        () => addon.writeRecord(lease, kind, id, Buffer.from(bytes)),
        () => removeReply(id)
      );
    },
    replaceReadyReply(id, expected, bytes, signal) {
      return publish(
        signal,
        () => addon.replaceReadyReply(lease, id, Buffer.from(expected), Buffer.from(bytes)),
        () => removeReply(id)
      );
    },
    removeReply,
    async take(limit, receive) {
      if (!Number.isSafeInteger(limit) || limit <= 0 || scanning)
        throw new Error('Invalid or overlapping custody inbox sweep');
      scanning = true;
      try {
        addon.verify(lease, path);
        for (let index = 0; index < limit; index++) {
          const entry = await nextEntry();
          if (!entry) break;
          const leaf = parseInboxRecord(entry.name);
          if (!leaf || leaf.kind === 'reply') continue;
          // Enumeration discovers names only. The addon resolves and claims a
          // bounded record through the already owned directory handle.
          const bytes = await addon.claimRecord(lease, leaf.kind, leaf.id);
          if (bytes) receive(leaf.kind, leaf.id, bytes);
        }
      } finally {
        scanning = false;
      }
    },
    async remove(deadline) {
      if (scanning) throw new Error('Custody inbox sweep is still active');
      await closeCursor();
      addon.verify(lease, path);
      for (let entry = await nextEntry(); entry; entry = await nextEntry()) {
        if (Date.now() >= deadline) throw new Error('Windows custody directory cleanup expired');
        const leaf = parseInboxRecord(entry.name);
        if (!leaf) continue;
        if (leaf.kind === 'reply') await removeReply(leaf.id);
        else await addon.claimRecord(lease, leaf.kind, leaf.id);
      }
      if (Date.now() >= deadline) throw new Error('Windows custody directory cleanup expired');
      // Unknown leaves and incomplete native records can keep the directory.
      // A failed empty removal is an uncertain cleanup, never a recursive delete.
      addon.verify(lease, path);
      addon.removeEmpty(lease);
      closed = true;
      await requireRemoved(path);
    },
    async close() {
      if (scanning) throw new Error('Custody inbox sweep is still active');
      try {
        await closeCursor();
      } finally {
        closeLease();
      }
    },
  };
}

/** Use the same broker interfaces with separately opened Windows metadata leases. */
export function createWindowsCustodyInboxes(addon: WindowsInboxAddon): CustodyInboxes {
  return {
    async create(parent) {
      const path = join(
        await realpath(parent),
        'dorkos-custody-' + randomBytes(16).toString('hex')
      );
      return mainInbox(addon, path);
    },
    async open(path) {
      const lease = addon.open(path);
      return {
        write(kind, id, bytes, signal) {
          return publish(signal, () => addon.writeRecord(lease, kind, id, Buffer.from(bytes)));
        },
        readReply: (id) => addon.readReply(lease, id),
        async close() {
          addon.close(lease);
        },
      };
    },
  };
}
