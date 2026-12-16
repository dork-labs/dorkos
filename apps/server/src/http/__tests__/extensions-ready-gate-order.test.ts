/**
 * The extensions' ready gate stands in front of the hand routes in the real
 * composed app (`http/hono-api.ts`): a request to an app's own API made while
 * the first extension scan runs waits for the scan, rather than reaching
 * `/api/ext/:id/*` first and answering from records no scan has filled.
 *
 * The manager, discovery, config and routing are real, on a throwaway data
 * directory; the first scan is only held open until the test lets it go.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createDb, runMigrations } from '@dorkos/db';
import { frontDoorListener } from '../front-door.js';
import { composeFrontDoor } from '../hono-api.js';
import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
import { initAuth } from '../../services/core/auth/index.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { ExtensionDiscovery } from '../../services/extensions/extension-discovery.js';
import { ExtensionManager } from '../../services/extensions/extension-manager.js';
import { env } from '../../env.js';
import '../../__tests__/wire-member-directory.js';
import '../../startup/__tests__/wire-person-gate.js';

const ID = 'kestrel-board';
const LOCAL = `localhost:${env.DORKOS_PORT}`;
const target = swappableServer();

let home = '';
let manager: ExtensionManager;

beforeAll(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ext-ready-gate-order-')));
  const dir = path.join(home, 'extensions', ID);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'extension.json'),
    JSON.stringify({ id: ID, name: 'Kestrel board', version: '1.0.0', description: 'A fixture' })
  );
  fs.writeFileSync(path.join(dir, 'index.ts'), 'export function activate() {}\n');
  initConfigManager(home);
  const db = createDb(path.join(home, 'auth.db'));
  runMigrations(db);
  initAuth(db, home);
  manager = new ExtensionManager(home, []);
  const app = frontDoorListener(
    composeFrontDoor(new MainRequestAdmission(), {
      extensions: { manager, dorkHome: home, getCwd: () => null },
    })
  );
  target.mount(app);
});

afterAll(async () => {
  vi.restoreAllMocks();
  await manager.whenIdle();
  await manager.whenSkillsSettled();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('the composed app while the first extension scan runs', () => {
  it('holds a request to an app’s own API until the scan is done', async () => {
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
      return discover.apply(this, args);
    });
    const starting = manager.initialize(null);
    await started;

    let answered = false;
    const answer = request(target.server)
      .get(`/api/ext/${ID}/ping`)
      .set({ host: LOCAL })
      .then((res) => {
        answered = true;
        return res;
      });
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Registered after the gate, the `/api/ext` route has not answered yet.
    expect(answered).toBe(false);

    release();
    await starting;
    const res = await answer;
    // The scanned answer: the app is known, and has no server routes.
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'not_found', detail: `${ID} has no server routes.` });
  });
});
