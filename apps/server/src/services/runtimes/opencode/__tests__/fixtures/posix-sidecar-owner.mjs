// Only the test runner launches these disposable Node processes. No app runtime is involved.
import { fork } from 'node:child_process';
import { renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath } from 'node:url';

const [mode, readyFile, ...rest] = process.argv.slice(2);
const fixture = fileURLToPath(import.meta.url);

if (mode === 'member') {
  process.on('SIGTERM', () => {});
  // Bound lifetime even if the test fails before its owner is ready.
  setTimeout(() => process.exit(0), 10_000);
  process.send({ pid: process.pid });
} else if (mode === 'target') {
  const member = fork(fixture, ['member', readyFile], {
    execArgv: [],
    env: {},
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const timeout = setTimeout(() => process.exit(0), 10_000);
  process.once('SIGTERM', () => process.exit(0));
  member.once('message', ({ pid }) => {
    const partial = readyFile + '.writing';
    writeFileSync(partial, JSON.stringify({ target: process.pid, member: pid }));
    renameSync(partial, readyFile);
  });
  member.once('exit', () => clearTimeout(timeout));
} else if (mode === 'owner') {
  const [portFile, anchorFile, executable = process.execPath] = rest;
  const { createPosixSidecarPort } = createRequire(import.meta.url)(portFile);
  const child = await createPosixSidecarPort(async () => anchorFile).start(
    {
      executable,
      argv: [fixture, 'target', readyFile],
      cwd: process.cwd(),
      env: {},
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
      deadline: Date.now() + 5_000,
    },
    new globalThis.AbortController().signal
  );
  process.send({
    pid: child.pid,
    executable: process.execPath,
    electron: process.versions.electron,
  });
  // A normally retired test owner also drops its private channel.
  process.once('message', () => process.exit(0));
}
