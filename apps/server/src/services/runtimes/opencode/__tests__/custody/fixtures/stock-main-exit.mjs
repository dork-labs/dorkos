/** Observe only this worker's empty scope while its Vitest event loop is blocked. */
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { parentPort, workerData } from 'node:worker_threads';
import { tsImport } from 'tsx/esm/api';

const { acquireWorkerCustody } = await tsImport('../worker.ts', import.meta.url);
const { connectPosixWorker } = await tsImport('../posix-endpoint.ts', import.meta.url);
const { provided, cell } = workerData;
const sockets = [];
let firstEnd;
let ended = 0;
let closed = 0;
function observe({ socket }) {
  sockets.push(socket);
  socket.once('end', () => {
    firstEnd ??= Date.now();
    ended++;
  });
  socket.once('close', () => closed++);
}
const deadline = Date.now() + 22_000;
let directory;
await acquireWorkerCustody({
  provided,
  admitted: true,
  signal: new globalThis.AbortController().signal,
  deadline,
  async connect(reply, signal) {
    assert.equal(reply.transport, 'posix');
    directory = reply.directory;
    const net = channel('net.client.socket');
    net.subscribe(observe);
    try {
      return await connectPosixWorker(reply, signal);
    } finally {
      net.unsubscribe(observe);
    }
  },
});
assert.equal(sockets.length, 4);
assert(sockets.every((socket) => !socket.destroyed && !socket.readableEnded));
parentPort.postMessage({ directory, deadline });
while (closed < 4 || !existsSync(join(tmpdir(), 'main-exited'))) {
  assert(Date.now() < deadline);
  await sleep(5);
}
// No worker cancellation or explicit channel close can precede this observation.
writeFileSync(
  join(tmpdir(), 'scope-eof.json'),
  JSON.stringify({
    firstEnd,
    ended,
    closed,
    observed: Date.now(),
    worker: process.pid,
  }),
  { flag: 'wx', mode: 0o600 }
);
assert.equal(Atomics.notify(cell, 0, 1), 1);
