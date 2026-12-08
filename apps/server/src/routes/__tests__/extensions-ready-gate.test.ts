/**
 * The extension system's first scan runs behind the open port, so a request
 * that arrives mid-scan waits for it and gets the scanned answer, never an
 * empty list (`routes/extensions-ready-gate.ts`).
 *
 * Nothing is faked: the manager, discovery and config are real on a throwaway
 * data directory. The first scan is only held open, once it has started,
 * until the test lets it go.
 *
 * @vitest-environment node
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnv } from '../../http/api-chain.js';
import { ExtensionDiscovery } from '../../services/extensions/extension-discovery.js';
import { ExtensionManager } from '../../services/extensions/extension-manager.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { ExtensionFileWatcher } from '../../services/extensions/copies/extension-file-watcher.js';
import {
  ExtensionsStoppingError,
  startFailed,
} from '../../services/extensions/boot/extension-readiness.js';
import { extensionsReadyGate, holdUntilExtensionsReady } from '../extensions-ready-gate.js';
import { marketplaceOffReason, mountMarketplaceOffWhen } from '../marketplace-off.js';

const ID = 'kestrel-board';

let dorkHome: string;
let manager: ExtensionManager;

beforeEach(async () => {
  dorkHome = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ext-ready-gate-')));
  const dir = path.join(dorkHome, 'extensions', ID);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, 'extension.json'),
    JSON.stringify({ id: ID, name: 'Kestrel board', version: '1.0.0', description: 'A fixture' })
  );
  await fs.writeFile(path.join(dir, 'index.ts'), 'export function activate() {}\n');
  initConfigManager(dorkHome);
  manager = new ExtensionManager(dorkHome, []);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await manager.whenIdle();
  await manager.whenSkillsSettled();
  await fs.rm(dorkHome, { recursive: true, force: true });
});

/** Hold the first scan open once discovery has started, until `release`; then fail with `fails`. */
function holdFirstScan(fails?: Error): { started: Promise<void>; release: () => void } {
  let start!: () => void;
  const started = new Promise<void>((resolve) => (start = resolve));
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const discover = ExtensionDiscovery.prototype.discover;
  vi.spyOn(ExtensionDiscovery.prototype, 'discover').mockImplementation(async function (
    this: ExtensionDiscovery,
    ...args: Parameters<typeof discover>
  ) {
    start();
    await released;
    if (fails) throw fails;
    return discover.apply(this, args);
  });
  return { started, release };
}

/** An app that lists the manager's extensions behind the gate, as the real mount does. */
function listingApp(gate?: Parameters<typeof extensionsReadyGate>[1]): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();
  if (gate === undefined) holdUntilExtensionsReady(app, manager);
  else app.use('/api/extensions', extensionsReadyGate(manager, gate));
  app.get('/api/extensions', (c) => c.json(manager.listPublic().map((ext) => ext.id)));
  // Registered as the real routes are: an app's own paths, then the media route.
  app.get('/api/extensions/:id/bundle', (c) => c.text(`bundle of ${c.req.param('id')}`));
  app.get('/api/extensions/media/:ticket', (c) => c.text('bytes'));
  return app;
}

describe('a request made while the first extension scan runs', () => {
  it('waits for the scan and lists what it found, not an empty list', async () => {
    const { started, release } = holdFirstScan();
    const starting = manager.initialize(null);
    await started;

    let answered = false;
    const answer = Promise.resolve(listingApp().request('/api/extensions')).then((res) => {
      answered = true;
      return res;
    });
    // Still held: nothing answers from records no scan has filled.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(answered).toBe(false);

    release();
    const res = await answer;
    await starting;

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([ID]);
  });

  it('never holds a media ticket’s bytes, which a <video> fetches unsigned', async () => {
    const { started, release } = holdFirstScan();
    const starting = manager.initialize(null);
    await started;

    const res = await listingApp().request(`/api/extensions/media/${'a'.repeat(43)}`);
    release();
    await starting;

    expect(res.status).toBe(200);
  });

  it('holds a mini app named media, whose paths are not tickets', async () => {
    const { started, release } = holdFirstScan();
    const starting = manager.initialize(null);
    await started;

    let answered = false;
    const answer = Promise.resolve(listingApp().request('/api/extensions/media/bundle')).then(
      (res) => {
        answered = true;
        return res;
      }
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(answered).toBe(false);

    release();
    await starting;
    expect((await answer).status).toBe(200);
  });

  it('is told to try again, never "none", when the scan outlasts the wait', async () => {
    const { started, release } = holdFirstScan();
    const starting = manager.initialize(null);
    await started;

    const res = await listingApp(10).request('/api/extensions');
    release();
    await starting;

    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('5');
    expect(await res.json()).toMatchObject({
      code: 'temporarily_unavailable',
      detail: 'Mini apps are still loading. Try again in a moment.',
    });
  });
});

describe('a first extension scan that fails', () => {
  it('leaves no extension, refuses later changes, and says so to a request', async () => {
    vi.spyOn(ExtensionDiscovery.prototype, 'discover').mockRejectedValue(new Error('disk gone'));

    await expect(manager.initialize(null)).rejects.toThrow('disk gone');

    expect(manager.listRecords()).toEqual([]);
    await expect(manager.reload()).rejects.toThrow();
    const res = await listingApp().request('/api/extensions');
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      detail: 'Mini apps couldn’t start. Restart DorkOS to try again.',
    });
  });
});

describe('a first extension scan that fails, like no extension system at all', () => {
  it('starts no source-folder watcher, and turns a started marketplace off with why', async () => {
    const opens = vi.spyOn(ExtensionFileWatcher.prototype, 'start');
    const { started, release } = holdFirstScan(new Error('disk gone'));
    const marketplace = new Hono<ApiEnv>();
    mountMarketplaceOffWhen(marketplace, () =>
      startFailed(manager) ? marketplaceOffReason(true, undefined) : undefined
    );
    marketplace.get('/api/marketplace/sources', (c) => c.json([]));

    const starting = manager.initialize(null);
    await started;
    // Still scanning: the marketplace answers as usual.
    expect((await marketplace.request('/api/marketplace/sources')).status).toBe(200);
    // Boot asks for the watcher while the scan runs; the scan then fails.
    const watching = manager.startFileWatcher();
    release();
    await expect(starting).rejects.toThrow();
    await watching;

    expect(opens).not.toHaveBeenCalled();
    const off = await marketplace.request('/api/marketplace/sources');
    expect(off.status).toBe(503);
    expect(await off.json()).toMatchObject({ code: 'marketplace_not_started' });
  });
});

describe('DorkOS stopping while the first extension scan runs', () => {
  it('halts the scan before it records anything, and runs nothing after', async () => {
    const { started, release } = holdFirstScan();
    const ended = manager.initialize(null).catch((err: unknown) => err);
    await started;

    // Shutdown waits for the step under way, which halts at its next check.
    const stopping = manager.stop();
    release();
    await stopping;

    expect(await ended).toBeInstanceOf(ExtensionsStoppingError);
    expect(manager.listRecords()).toEqual([]);
    await expect(manager.reload()).rejects.toThrow();
  });
});
