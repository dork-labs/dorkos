/** Run explicitly on Windows after the witness producer supplies its guardian manifest digest. */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { observeSmokeScopeLoss } from './standalone-scope-witness.mjs';
import {
  processStarted,
  turnProcessNote,
} from '../../../../../scripts/harness-smoke/probe-report.ts';
import { runWindowsOwnedProbe } from '../../../../../scripts/harness-smoke/windows-owned-probe.mjs';

test('completes a standalone smoke probe with the selected Windows guardian', async (context) => {
  const manifestSha256 = process.env.GUARDIAN_MANIFEST_SHA256 ?? '';
  assert.match(manifestSha256, /^[a-f0-9]{64}$/, 'Supply the producer manifest digest');
  assert.equal(process.platform, 'win32', 'The witness requires Windows');

  const root = await mkdtemp(join(tmpdir(), 'dorkos-windows-smoke-'));
  const marker = join(root, 'fixture.pid');
  const probe = {
    command: process.execPath,
    args: [
      '-e',
      `const fs = require('node:fs');
       require('node:assert/strict').equal(fs.readFileSync(0).length, 0);
       fs.writeFileSync(process.argv[1], String(process.pid), { flag: 'wx' });
       process.stdout.write('fixture output');
       process.stderr.write('fixture diagnostic');
       process.exitCode = 23;`,
      '--',
      marker,
    ],
    env: {},
  };
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => /^(systemroot|windir)$/i.test(name))
  );
  let cleanup;
  async function run(digest) {
    cleanup = undefined;
    const result = await runWindowsOwnedProbe(probe, root, env, 10_000, {
      manifestSha256: digest,
      mainSignal: new globalThis.AbortController().signal,
      scopeSignal: new globalThis.AbortController().signal,
    });
    cleanup = result.cleanup;
    return result;
  }

  try {
    const wrongDigest = (manifestSha256[0] === '0' ? '1' : '0') + manifestSha256.slice(1);
    const refused = await run(wrongDigest);
    assert.equal(refused.cleanup, 'never-acquired');
    assert.equal(processStarted(refused, true), false);
    await assert.rejects(readFile(marker), { code: 'ENOENT' });

    const result = await run(manifestSha256);
    assert.equal(processStarted(result, true), true);
    assert.equal(await readFile(marker, 'utf8'), String(result.pid));
    assert.deepEqual(result, {
      stdout: 'fixture output',
      stderr: 'fixture diagnostic',
      pid: result.pid,
      status: 23,
      signal: null,
      start: 'confirmed',
      cleanup: 'cleaned-owned',
    });
    assert.equal(
      turnProcessNote(result, 10_000),
      'Note: The turn exited with code 23.\nstderr:\nfixture diagnostic'
    );
    cleanup = undefined;
    await observeSmokeScopeLoss(root, env, manifestSha256, context);
    cleanup = 'cleaned-owned';
  } finally {
    if (cleanup === 'cleaned-owned' || cleanup === 'never-acquired') {
      await rm(root, { recursive: true });
    }
  }
});
