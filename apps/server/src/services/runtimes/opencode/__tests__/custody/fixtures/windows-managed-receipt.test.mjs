import assert from 'node:assert/strict';
import { test } from 'node:test';
import { managedReceipt } from './windows-managed-receipt.mjs';

function example(arch, baseline = false) {
  const identity = { source: 'a'.repeat(40), arch, node: 'v24.0.0' };
  const version = '1.2.3';
  const sri = `sha512-${'A'.repeat(86)}==`;
  const names = [`opencode-windows-${arch}`];
  if (arch === 'x64') names.push('opencode-windows-x64-baseline');
  const versions = Object.fromEntries(names.map((name) => [name, version]));
  const pins = Object.fromEntries(names.map((name) => [`${name}@${version}`, sri]));
  const data = {
    ...identity,
    version,
    status: 'passed',
    npmVersion: '10.0.0',
    archives: Object.fromEntries(['opencode-ai', ...names].map((name) => [name, sri])),
    selected: {
      name: names[baseline ? 1 : 0],
      sha256: 'f'.repeat(64),
      machine: arch === 'x64' ? 0x8664 : 0xaa64,
      shim: 'opencode.cmd',
      resolvedExecutable: 'opencode.exe',
    },
    launch: { argument: '--version', version, exitCode: 0 },
  };
  return { data, host: { identity, versions, pins, code: 0, signal: null } };
}

test('accepts a closed version check for each eligible installed executable', () => {
  for (const { data, host } of [example('arm64'), example('x64'), example('x64', true)]) {
    assert.deepEqual(managedReceipt(data, host), data);
  }
});

test('rejects installation alone, a different build or runner, and incomplete launches', () => {
  const { data, host } = example('arm64');
  const { launch, ...install } = data;
  for (const invalid of [
    install,
    { ...data, launch: { ...launch, version: '9.9.9' } },
    { ...data, launch: { ...launch, exitCode: 1 } },
    { ...data, selected: { ...data.selected, resolvedExecutable: 'opencode.cmd' } },
    { ...data, source: 'b'.repeat(40) },
    { ...data, extra: 'unexpected' },
  ])
    assert.throws(() => managedReceipt(invalid, host));
  for (const change of [{ pins: {} }, { code: 1 }, { signal: 'SIGTERM' }]) {
    assert.throws(() => managedReceipt(data, { ...host, ...change }));
  }
});

test('keeps only recognized failure phases for the same probe', () => {
  const { data, host } = example('x64');
  const failed = { ...host.identity, version: data.version, status: 'failed', stage: 'version' };
  assert.deepEqual(managedReceipt(failed, { ...host, code: 1 }), failed);
  assert.throws(() => managedReceipt({ ...failed, stage: 'unexpected detail' }, host));
});
