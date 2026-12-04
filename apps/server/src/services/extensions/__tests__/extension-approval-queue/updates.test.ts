/**
 * An updated mini app's approval says it is an update, from the version the
 * person last allowed, and what it asks for beyond that (DOR-4984).
 *
 * The case that matters: an approved plugin update carries the app's pin to
 * the new files (DOR-4987), so the digest no longer differs, and only a wider
 * reach still waits. The carry is written here the way the update's carry
 * writes it: the stored approval with the new folder digest, nothing else.
 */
import {
  state,
  h,
  server,
  EXT_ID,
  approvalArrivals,
  historyRows,
  extensionDir,
  writeManifest,
  installPlugin,
  card,
  pending,
} from './harness.js';
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import request from '@dorkos/test-utils/supertest';
import { APPROVAL_WHY_MAX_LENGTH } from '../../extension-approval-queue.js';

/** Approve the copy on disk now, as a person would from its card. */
async function approve(): Promise<void> {
  const res = await request(server).put(`/api/extensions/${EXT_ID}/run-approval`).send(card());
  expect(res.status).toBe(200);
  await h.queue.sync();
}

/** Move the stored pin to the files on disk now, as an approved update does. */
async function carryPin(): Promise<void> {
  const digest = h.manager.get(EXT_ID)!.currentDigest!;
  const source = state.extensions.approvedSources[EXT_ID]!;
  state.extensions = {
    ...state.extensions,
    approvedSources: {
      ...state.extensions.approvedSources,
      [EXT_ID]: { ...source, digest, personApprovedDigest: digest },
    },
  };
  await h.manager.reload();
  await h.queue.sync();
}

const SEPARATE = { serverEntry: './server.ts', runtime: 'subprocess' as const };

describe('an updated mini app asks as an update', () => {
  it('names the version it came from and the wider reach, after its pin was carried', async () => {
    await installPlugin('flow', {
      name: 'Flow',
      contributions: { 'right-panel': true },
      serverCapabilities: { ...SEPARATE, allow: { net: ['api.example.com'] } },
    });
    fs.writeFileSync(path.join(extensionDir('flow'), 'server.ts'), 'export default () => {};');
    // Turned on once its server half is there, as the installer would.
    await h.manager.reload();
    await h.manager.enable(EXT_ID);
    await approve();
    expect(state.extensions.approvedSources[EXT_ID]?.personApprovedVersion).toBe('1.0.0');

    writeManifest('flow', {
      version: '1.1.0',
      serverCapabilities: {
        ...SEPARATE,
        allow: { net: ['api.example.com', 'api.other.example'] },
      },
    });
    await h.manager.reload();
    await carryPin();

    const [row] = await pending();
    expect(row).toMatchObject({
      version: '1.1.0',
      updatedFrom: '1.0.0',
      placesOnly: false,
      added: expect.objectContaining({ net: ['api.other.example'] }),
      why: 'Updated from 1.0.0 to 1.1.0. It now also wants to connect to api.other.example. It runs as you.',
    });
    expect(approvalArrivals().at(-1)).toMatchObject({
      title: 'Allow the Flow update?',
      body: row!.why,
    });

    await approve();
    expect(await pending()).toEqual([]);
    expect(historyRows()[0]).toMatchObject({
      outcome: 'approved',
      title: 'You allowed the Flow update',
    });
    // It newly shows nowhere, so the row does not say "Flow tab added".
    expect(historyRows()[0]?.body ?? null).toBeNull();
    expect(state.extensions.approvedSources[EXT_ID]?.personApprovedVersion).toBe('1.1.0');
  });

  it('names the version it came from when only new places wait', async () => {
    await installPlugin('flow', { name: 'Flow', contributions: { 'right-panel': true } });
    await approve();

    writeManifest('flow', {
      version: '1.1.0',
      contributions: { 'right-panel': true, 'command-palette.items': true },
    });
    await h.manager.reload();
    await carryPin();

    const [row] = await pending();
    expect(row).toMatchObject({
      version: '1.1.0',
      updatedFrom: '1.0.0',
      placesOnly: true,
      why: 'Updated from 1.0.0 to 1.1.0. It now also wants to show ⌘K commands. It runs as you.',
    });

    await approve();
    expect(historyRows()[0]).toMatchObject({
      title: 'You allowed the Flow update',
      body: '⌘K commands added',
    });
  });

  it('calls an edit after a carried update an edit, not that update again', async () => {
    await installPlugin('flow', { name: 'Flow', contributions: { 'right-panel': true } });
    await approve();
    writeManifest('flow', { version: '1.1.0' });
    await h.manager.reload();
    // The person allowed the update on its card, so it runs at 1.1.0.
    await carryPin();
    expect(await pending()).toEqual([]);

    fs.writeFileSync(path.join(extensionDir('flow'), 'index.ts'), 'export const edited = 1;\n');
    await h.manager.reload();
    await h.queue.sync();

    const [row] = await pending();
    expect(row).toMatchObject({ version: '1.1.0', updatedFrom: null });
    expect(row!.why).toBe('Flow changed since you approved it: index.ts. It runs as you.');
  });

  it('calls a downgrade of the approved copy a change, not an update', async () => {
    await installPlugin('flow', { name: 'Flow', version: '1.2.0' });
    await approve();

    writeManifest('flow', { version: '1.1.0' });
    await h.manager.reload();
    await h.queue.sync();

    const [row] = await pending();
    expect(row).toMatchObject({ version: '1.1.0', updatedFrom: null });
    expect(row!.why).toBe('Flow changed since you approved it: extension.json. It runs as you.');
    expect(approvalArrivals().at(-1)).toMatchObject({ title: 'Turn on Flow?' });
  });

  it('keeps an update’s line within the row’s length, however much it asks for', async () => {
    const host = (n: number) => `${'h'.repeat(60)}${n}.example`;
    await installPlugin('flow', {
      name: 'Flow',
      serverCapabilities: { ...SEPARATE, allow: { net: [host(0)] } },
    });
    fs.writeFileSync(path.join(extensionDir('flow'), 'server.ts'), 'export default () => {};');
    await h.manager.reload();
    await h.manager.enable(EXT_ID);
    await approve();

    writeManifest('flow', {
      version: '1.1.0',
      serverCapabilities: {
        ...SEPARATE,
        allow: {
          net: [0, 1, 2, 3, 4].map(host),
          run: ['a'.repeat(60), 'b'.repeat(60)],
          agents: true,
        },
      },
    });
    await h.manager.reload();
    await carryPin();

    const why = String((await pending())[0]?.why);
    expect(why.startsWith('Updated from 1.0.0 to 1.1.0. It now also wants to connect to')).toBe(
      true
    );
    expect(why.length).toBeLessThanOrEqual(APPROVAL_WHY_MAX_LENGTH);
    expect(why.endsWith('It runs as you.')).toBe(true);
  });

  it('still asks a first install to turn on, in its own words', async () => {
    await installPlugin();
    const [row] = await pending();
    expect(row).toMatchObject({ updatedFrom: null });
    expect(approvalArrivals().at(-1)).toMatchObject({ title: 'Turn on Flow?' });
  });
});
