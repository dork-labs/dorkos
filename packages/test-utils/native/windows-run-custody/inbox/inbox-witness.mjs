/** Explicit Windows fixture for the source-built, in-process inbox helper. */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstat, mkdtemp, readFile, realpath, rmdir, unlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { promisify } from 'node:util';
import { resolveWindowsInboxArtifact } from '../../../src/run-custody/windows/inbox-artifact.mjs';

assert.equal(process.platform, 'win32', 'This fixture requires an actual Windows runner');
const args = process.argv.slice(2);
const prepared = args[0] === '--prepared' ? args.splice(0, 3) : [];
const executionPath = prepared.length
  ? (
      await resolveWindowsInboxArtifact({
        architecture: process.arch,
        node: process.versions.node,
        directory: prepared[1],
        manifestSha256: prepared[2],
      })
    ).path
  : './build/Release/custody_inbox.node';
const native = createRequire(import.meta.url)(executionPath);
const execute = promisify(execFile);
const ownerEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => /^(systemroot|windir|temp|tmp)$/i.test(name))
);
const requestId = '0123456789abcdef0123456789abcdef';
const request = Buffer.from('{"kind":"acquire","name":"fixture"}');
const cancel = Buffer.from('{"kind":"cancel","name":"fixture"}');
const ready = Buffer.from('{"kind":"ready","name":"fixture"}');
const grant = Buffer.from('{"kind":"grant","name":"fixture"}');

async function inspectAcl(directory, record) {
  const shell = join(
    process.env.SystemRoot,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  );
  const script = fileURLToPath(new URL('./inspect-inbox-acl.ps1', import.meta.url));
  const observation = execute(
    shell,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', script, directory, record],
    { windowsHide: true, timeout: 15_000, env: ownerEnv }
  );
  observation.child.stdin.end();
  const { stdout } = await observation;
  assert.equal(stdout.trim(), 'private directory and record ACLs observed');
}

async function worker(directory, expectedId) {
  const lease = native.open(directory);
  try {
    native.verify(lease, directory);
    assert.equal(native.identity(lease).toString('hex'), expectedId);
    await native.writeRecord(lease, 'request', requestId, request);
    await native.writeRecord(lease, 'cancel', requestId, cancel);
  } finally {
    native.close(lease);
  }
}

async function verifyRecords(lease, directory) {
  const workerLease = native.open(directory);
  try {
    assert.throws(() => native.claimRecord(workerLease, 'request', requestId), {
      code: 'DORKOS_PRIVATE_INBOX',
    });
    await assert.rejects(native.writeRecord(workerLease, 'request', requestId, cancel), {
      code: 'DORKOS_PRIVATE_INBOX',
    });
    assert.deepEqual(await native.claimRecord(lease, 'request', requestId), request);
    assert.equal(await native.claimRecord(lease, 'request', requestId), undefined);
    assert.deepEqual(await native.claimRecord(lease, 'cancel', requestId), cancel);

    await native.writeRecord(lease, 'reply', requestId, ready);
    assert.deepEqual(await native.readReply(workerLease, requestId), ready);
    await assert.rejects(native.replaceReadyReply(lease, requestId, cancel, grant), {
      code: 'DORKOS_PRIVATE_INBOX',
    });
    assert.deepEqual(await native.readReply(workerLease, requestId), ready);
    await native.replaceReadyReply(lease, requestId, ready, grant);
    assert.deepEqual(await native.readReply(workerLease, requestId), grant);
    await native.removeReply(lease, requestId);
    await native.removeReply(lease, requestId);
    assert.equal(await native.readReply(workerLease, requestId), undefined);
  } finally {
    native.close(workerLease);
  }
}

async function witness() {
  const parent = await mkdtemp(join(await realpath(tmpdir()), 'custody-inbox-witness-'));
  const name = () => join(parent, 'dorkos-custody-' + randomBytes(16).toString('hex'));
  const directory = name();
  const lease = native.create(directory);
  const record = join(directory, 'request-' + requestId + '.json');
  try {
    native.verify(lease, directory);
    const id = native.identity(lease);
    assert.equal(id.length, 24);
    await execute(
      process.execPath,
      [fileURLToPath(import.meta.url), ...prepared, '--worker', directory, id.toString('hex')],
      {
        env: ownerEnv,
        timeout: 15_000,
        windowsHide: true,
      }
    );
    assert.deepEqual(await readFile(record), request);
    await inspectAcl(directory, record);
    assert.throws(() => native.removeEmpty(lease), { code: 'DORKOS_PRIVATE_INBOX' });
    native.verify(lease, directory);

    const next = name();
    const successor = native.create(next);
    try {
      assert.notDeepEqual(native.identity(successor), id);
      assert.throws(() => native.verify(lease, next), { code: 'DORKOS_PRIVATE_INBOX' });
      native.verify(successor, next);
      assert.equal(await native.claimRecord(successor, 'request', requestId), undefined);
    } finally {
      native.removeEmpty(successor);
    }
    await assert.rejects(lstat(next), { code: 'ENOENT' });
    await verifyRecords(lease, directory);
  } finally {
    try {
      native.verify(lease, directory);
      for (const kind of ['request', 'cancel', 'reply']) {
        await unlink(join(directory, kind + '-' + requestId + '.json')).catch((error) => {
          if (error.code !== 'ENOENT') throw error;
        });
      }
      native.removeEmpty(lease);
    } finally {
      native.close(lease);
    }
    await assert.rejects(lstat(directory), { code: 'ENOENT' });
    await rmdir(parent);
  }
  process.stdout.write(
    JSON.stringify({
      platform: process.platform,
      arch: process.arch,
      directory: 'removed',
      workerIdentityMatched: true,
      inheritedRecordAcl: true,
      metadataRecordsVerified: true,
    }) + '\n'
  );
}

if (args[0] === '--worker') await worker(args[1], args[2]);
else await witness();
