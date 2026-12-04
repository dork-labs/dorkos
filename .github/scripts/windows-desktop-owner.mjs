/** Recheck the finished unsigned directory after electron-builder has returned. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import {
  builtOwnerEntryDigest,
  checkPackagedOwner,
} from '../../apps/desktop/scripts/windows-opencode-owner.mjs';
import { checkedBytes } from '../../packages/test-utils/src/run-custody/windows/artifact-files.mjs';
import {
  WINDOWS_CUSTODY_PROTOCOL,
  WINDOWS_CUSTODY_SDK,
  windowsCustodySha256,
} from '../../packages/test-utils/src/run-custody/windows/build-inputs.mjs';

assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
assert.equal(head, process.env.EXPECTED_HEAD);
const desktop = await realpath('apps/desktop');
const receipt = await checkedBytes(
  join(desktop, 'dist', 'server', 'opencode-owner-win32-x64.json'),
  8192
);
const {
  origin,
  protocolVersion,
  architecture,
  machine,
  compiler,
  sdk,
  artifactBytes,
  artifactSha256,
} = JSON.parse(receipt);
assert.equal(origin, 'dorkos/opencode-owner');
assert.equal(protocolVersion, WINDOWS_CUSTODY_PROTOCOL);
assert.equal(architecture, process.arch);
assert.equal(machine, 0x8664);
assert.equal(sdk, WINDOWS_CUSTODY_SDK);
assert.match(compiler, /^19\.44\.\d{5}(?:\.\d+)?$/);
assert.match(artifactSha256, /^[a-f0-9]{64}$/);
assert.ok(
  Number.isSafeInteger(artifactBytes) && artifactBytes > 0 && artifactBytes <= 8 * 1024 * 1024
);
const receiptSha256 = windowsCustodySha256(receipt);
const serverEntrySha256 = await builtOwnerEntryDigest(desktop, receiptSha256);
await checkPackagedOwner(join(desktop, 'release', 'win-unpacked'), {
  entry: serverEntrySha256,
  image: artifactSha256,
  receipt: receiptSha256,
  bytes: artifactBytes,
});
const proof = JSON.stringify({
  package: 'desktop-unsigned-dir',
  head,
  architecture,
  machine,
  protocolVersion,
  compiler,
  sdk,
  receiptSha256,
  serverEntrySha256,
  artifactSha256,
  artifactBytes,
});
assert.ok(proof.length < 1024);
await writeFile(join(process.env.RUNNER_TEMP, 'windows-desktop-owner.json'), proof + '\n', {
  flag: 'wx',
});
