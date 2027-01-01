/** Owner-loss fixture. Both children ignore TERM and outlive the observation window. */
import { join } from 'node:path';
import { startOwnedApi } from '../../opencode-native/owned-api.js';

const root = process.argv[2]!;
const member = `
  process.on('SIGTERM', () => {});
  setTimeout(() => process.exit(2), 30000);
  process.send(process.pid);
`;
const api = `
  const { spawn } = require('node:child_process');
  process.on('SIGTERM', () => {});
  setTimeout(() => process.exit(2), 30000);
  const child = spawn(process.execPath, ['-e', ${JSON.stringify(member)}], {
    env: {}, stdio: ['ignore','ignore','ignore','ipc']
  });
  child.once('message', pid => {
    if (pid !== child.pid) process.exit(3);
    console.log(JSON.stringify([process.pid, pid]));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25000);
  });
`;
const handle = await startOwnedApi(
  {
    executable: process.execPath,
    argv: ['-e', api],
    env: {},
    cwd: root,
  },
  join(root, 'api.log'),
  AbortSignal.timeout(10_000)
);
if (process.connected && process.send) {
  process.once('disconnect', () => void handle.stop(false));
  process.send({ api: handle.pid });
} else {
  await handle.stop(false);
}
