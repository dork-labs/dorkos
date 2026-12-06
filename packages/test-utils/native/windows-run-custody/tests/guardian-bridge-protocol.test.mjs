import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { encodeGuardianRequest } from '../../../src/run-custody/windows/guardian-protocol.mjs';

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
  env: { FIXTURE: 'synthetic' },
  stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
};
const bridge = { mode: 'docker-pull-v1', relayFd: 6 };

test('ordinary DKG1 remains byte-identical and bridge framing retains separate target lanes', () => {
  const ordinary = encodeGuardianRequest(request, binding, 5000);
  // Captured from the literal published POSIX predecessor, using this synthetic request.
  assert.equal(
    createHash('sha256').update(ordinary).digest('hex'),
    'd4213e998687493e8945ec850a79f4f4961c48d685eb7b0c121a3222749f7f6a'
  );
  const extended = encodeGuardianRequest(request, binding, 5000, bridge);
  assert.equal(extended.subarray(0, 4).toString(), 'DKG2');
  assert.equal(extended.readUInt32LE(28), 1);
  assert.equal(extended.readUInt32LE(32), 6);
  assert.equal(extended.readUInt32LE(8), ordinary.readUInt32LE(8));
  assert.deepEqual(extended.subarray(4, 28), ordinary.subarray(4, 28));
  assert.deepEqual(extended.subarray(36), ordinary.subarray(28));
});

test('bridge mode refuses mismatched transport, target stdio and scope before encoding', () => {
  for (const invalid of [
    null,
    {},
    { ...bridge, mode: 'other' },
    { ...bridge, relayFd: 3 },
    { ...bridge, extra: true },
  ]) {
    assert.throws(() => encodeGuardianRequest(request, binding, 5000, invalid), /bridge request/);
  }
  assert.throws(
    () =>
      encodeGuardianRequest(
        { ...request, stdio: { ...request.stdio, stdin: 'pipe' } },
        binding,
        5000,
        bridge
      ),
    /bridge request/
  );
  assert.throws(
    () =>
      encodeGuardianRequest(
        { ...request, argv: ['--host=npipe:////./pipe/unrelated', ...request.argv.slice(1)] },
        binding,
        5000,
        bridge
      ),
    /bridge request/
  );
  assert.throws(
    () =>
      encodeGuardianRequest(
        { ...request, argv: [...request.argv, 'extra'] },
        binding,
        5000,
        bridge
      ),
    /bridge request/
  );
});
