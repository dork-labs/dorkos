/** Runs only through the disposable watched file in the Windows ownership witness. */
import { randomBytes } from 'node:crypto';
import { lstat, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { expect, inject, it } from 'vitest';
import type {} from '../global-setup.js';
import { inboxFilename } from '../inbox-backend.js';
import { decodeWorker, encodeMetadata } from '../metadata.js';
import { acquireWorkerCustody } from '../worker.js';
import {
  connectWindowsVitestProofWorker,
  loadWindowsVitestProofInboxes,
  windowsVitestProofSelection,
} from './windows-vitest-proof.js';

async function absent(path: string) {
  try {
    await lstat(path);
    return false;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return true;
    throw error;
  }
}

it('admits only the current stock watch generation', { timeout: 20_000 }, async ({ signal }) => {
  const proof = windowsVitestProofSelection(
    process.env.DORKOS_TEST_WINDOWS_VITEST_CUSTODY_PROOF ?? ''
  );
  const provided = inject('openCodeCustody');
  if (provided.kind !== 'available') throw new Error('Expected a prepared stock watch inbox');
  const { run, inbox } = provided;
  const root = await realpath(tmpdir());
  expect(dirname(inbox)).toBe(root);
  const inboxes = await loadWindowsVitestProofInboxes(proof);
  const deadline = Date.now() + 15_000;
  const current = async (scopeId: string) => {
    const worker = await acquireWorkerCustody({
      admitted: true,
      provided,
      inboxes,
      scopeId,
      signal,
      deadline,
      connect: (reply, owner) => connectWindowsVitestProofWorker(proof, reply, owner),
    });
    try {
      await worker.channel.close();
      return worker.channel.endpointId;
    } finally {
      await worker.close();
    }
  };
  const first = join(root, 'watch-first.json');
  const facts = { runId: run.runId, generation: run.generation, inbox: basename(inbox) };
  const save = (path: string, record: object) =>
    writeFile(path, JSON.stringify(record), { flag: 'wx', mode: 0o600 });

  if (await absent(first)) {
    const scopeId = randomBytes(16).toString('hex');
    const endpointId = await current(scopeId);
    // A valid but never submitted request, so neither expiry nor duplicate handling can reject it.
    const request = {
      kind: 'acquire' as const,
      requestId: randomBytes(16).toString('hex'),
      scopeId,
      deadline: null,
    };
    const signed = encodeMetadata(run, request);
    expect(decodeWorker(run, signed)).toEqual(request);
    await save(first, {
      ...facts,
      endpointId,
      scopeId,
      requestId: request.requestId,
      signed: Buffer.from(signed).toString('base64'),
    });
    return;
  }

  const previous = JSON.parse(await readFile(first, 'utf8')) as typeof facts & {
    scopeId: string;
    requestId: string;
    signed: string;
  };
  expect(previous.runId).toBe(run.runId);
  expect(previous.generation).not.toBe(run.generation);
  expect(previous.inbox).toMatch(/^dorkos-custody-[a-zA-Z0-9]+$/);
  expect(previous.inbox).not.toBe(facts.inbox);
  expect(await absent(join(root, previous.inbox))).toBe(true);
  const { requestId, scopeId } = previous;
  const received = await inboxes.open(inbox);
  try {
    const pending = inboxFilename('request', requestId);
    expect(
      await received.write('request', requestId, Buffer.from(previous.signed, 'base64'), signal)
    ).toBe(true);
    // Observe names only while the Windows broker claims the request exclusively.
    while ((await readdir(inbox)).includes(pending)) {
      if (Date.now() >= deadline)
        throw new Error('The stock broker did not consume the old request');
      await wait(25, undefined, { signal });
    }
    // Reusing the scope also rules out a silently admitted old request holding the name.
    const endpointId = await current(scopeId);
    expect((await readdir(inbox)).includes(inboxFilename('reply', requestId))).toBe(false);
    await save(join(root, 'watch-next.json'), { ...facts, endpointId });
  } finally {
    await received.close();
  }
});
