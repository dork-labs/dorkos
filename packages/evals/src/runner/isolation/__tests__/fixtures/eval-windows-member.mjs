// A detached descendant. The server exits without waiting for it. Its Job must
// stay alive through the rest of this work before disposal reports success.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';

const { pid, ppid: parent } = process;
const token = process.env.FIXTURE_TOKEN;
assert.ok(process.send && token && parent > 1);
const disconnected = once(process, 'disconnect', {
  signal: globalThis.AbortSignal.timeout(30_000),
});
process.send({ pid, parent, token });
await disconnected;
await delay(400);
// A disconnected pipe alone does not prove the server exited.
assert.throws(() => process.kill(parent, 0), { code: 'ESRCH' });
await writeFile('member-finished.json', JSON.stringify({ pid, parent, token }), { flag: 'wx' });
