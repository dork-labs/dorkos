import process from 'node:process';
import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
import test from 'node:test';

// This is a mocked native-process edge. It does not qualify Win32 execution.
test('bridge launch appends fd6 without changing ordinary guardian target lanes', async (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  const launches = [];
  const children = [];
  const bodies = [];
  t.mock.method(childProcess, 'spawn', (_helper, _argv, options) => {
    launches.push(options);
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stdio = [
      child.stdin,
      child.stdout,
      null,
      new PassThrough(),
      new PassThrough(),
      new PassThrough(),
      ...(options.stdio.length === 7 ? [new PassThrough()] : []),
    ];
    child.stdin.on('data', (body) => bodies.push(Buffer.from(body)));
    children.push(child);
    return child;
  });
  syncBuiltinESMExports();
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  try {
    const { launchPrivateWindowsGuardian } =
      await import('../../../src/run-custody/windows/guardian.mjs');
    const binding = {
      scopeId: 'a'.repeat(32),
      attemptId: 'b'.repeat(32),
      mainCapability: Buffer.alloc(32, 1),
      scopeCapability: Buffer.alloc(32, 2),
    };
    const request = {
      executable: 'C:\\fixture\\docker.exe',
      cwd: 'C:\\fixture',
      argv: [
        '--host=npipe:////./pipe/dorkos-eval-' + binding.scopeId,
        'image',
        'pull',
        '--quiet',
        '--',
        'fixture-local:stable',
      ],
      env: {},
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
    };
    for (const bridge of [undefined, { mode: 'docker-pull-v1', relayFd: 6 }]) {
      const started = launchPrivateWindowsGuardian({
        helper: 'C:\\fixture\\guardian.exe',
        request,
        binding,
        startupMs: 5000,
        bridge,
      });
      const child = children.at(-1);
      assert.deepEqual(launches.at(-1).stdio, [
        'overlapped',
        'overlapped',
        'ignore',
        'ignore',
        'pipe',
        'pipe',
        ...(bridge ? ['overlapped'] : []),
      ]);
      assert.equal(started.relay, bridge ? child.stdio[6] : undefined);
      const terminal = Buffer.alloc(32);
      terminal.write('DGR1');
      terminal.writeUInt32LE(3, 4);
      terminal.writeUInt32LE(1, 8);
      terminal.writeUInt32LE(50, 20);
      child.stdout.end(terminal);
      child.emit('exit', 0, null);
      assert.equal((await started.terminal).acquired, false);
      assert.equal(bodies.at(-1).subarray(0, 4).toString(), bridge ? 'DKG2' : 'DKG1');
    }
  } finally {
    for (const body of bodies) body.fill(0);
    for (const child of children) for (const stream of child.stdio) stream?.destroy();
    Object.defineProperty(process, 'platform', platform);
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});
