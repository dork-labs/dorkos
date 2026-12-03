import assert from 'node:assert/strict';

const phases = ['pins', 'cache', 'verify-cache', 'install', 'identify', 'version'];
const integrity = /^sha512-[A-Za-z0-9+/]{86}==$/;

/** Check a closed installer probe against the runner and publish only the expected fields. */
export function managedReceipt(data, { identity, versions, pins, code, signal }) {
  const { arch } = identity;
  assert.ok(arch === 'arm64' || arch === 'x64');
  const names = [`opencode-windows-${arch}`];
  if (arch === 'x64') names.push('opencode-windows-x64-baseline');
  const version = versions[names[0]];
  assert.match(version, /^\d+\.\d+\.\d+$/);

  if (data.status === 'failed') {
    assert.ok(phases.includes(data.stage));
    const result = { ...identity, version, status: 'failed', stage: data.stage };
    assert.deepEqual(data, result);
    return result;
  }

  assert.equal(code, 0);
  assert.equal(signal, null);
  assert.match(data.npmVersion, /^\d+\.\d+\.\d+$/);
  // The probe checks the wrapper and PE byte pins. Host archives must also match the lock.
  const archives = { 'opencode-ai': data.archives['opencode-ai'] };
  assert.match(archives['opencode-ai'], integrity);
  for (const name of names) {
    assert.equal(versions[name], version);
    archives[name] = pins[`${name}@${version}`];
    assert.match(archives[name], integrity);
  }
  const { name, sha256 } = data.selected;
  assert.ok(names.includes(name));
  assert.match(sha256, /^[a-f0-9]{64}$/);
  const result = {
    ...identity,
    version,
    status: 'passed',
    npmVersion: data.npmVersion,
    archives,
    selected: {
      name,
      sha256,
      machine: arch === 'x64' ? 0x8664 : 0xaa64,
      shim: 'opencode.cmd',
      resolvedExecutable: 'opencode.exe',
    },
    launch: { argument: '--version', version, exitCode: 0 },
  };
  assert.deepEqual(data, result);
  return result;
}
