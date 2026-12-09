/**
 * The `migrating` message is sent right before the server child's event loop
 * blocks for minutes. On the `child_process.fork` path it must leave at once,
 * not when the loop frees up, or the parent's boot timer kills the child
 * mid-update. A real fork of a real child, no mocks.
 */
import { fork } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const CHILD = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'blocking-migration-child.mjs'
);
const BLOCK_MS = 1_500;

describe('the migrating message on the fork path', () => {
  it('reaches the parent while the child is still blocked', async () => {
    const child = fork(CHILD, [String(BLOCK_MS)], {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    let migratingAt: number | null = null;
    let blockEndedAt: number | null = null;
    child.on('message', (msg: { type: string; blockEndedAt?: number }) => {
      if (msg.type === 'migrating') migratingAt = Date.now();
      if (msg.type === 'migrated') blockEndedAt = msg.blockEndedAt ?? null;
    });
    // `disconnect`, not `exit`: the channel closes only after every message on
    // it has been read, while `exit` can come first.
    await new Promise<void>((resolve, reject) => {
      child.once('disconnect', () => resolve());
      child.once('error', reject);
    });

    // Both readings are the same wall clock in two processes. Had the send
    // waited for the loop, the message would land after the block ended.
    expect(migratingAt).not.toBeNull();
    expect(blockEndedAt).not.toBeNull();
    expect(migratingAt!).toBeLessThan(blockEndedAt!);
  });
});
