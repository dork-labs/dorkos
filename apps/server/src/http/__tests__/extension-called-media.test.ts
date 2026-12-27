/**
 * A mini app called `media` keeps every route a mini app has, beside the video
 * route's fixed path (`/api/extensions/media/:ticket`, `routes/extension-media.ts`):
 * on the composed app, each route answers it as it answers an app with another name.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createDb, runMigrations } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';

import census from './route-census.baseline.json' with { type: 'json' };
import { frontDoorListener } from '../front-door.js';
import { composeFrontDoor } from '../hono-api.js';
import { env } from '../../env.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { initAuth } from '../../services/core/auth/index.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
import { ExtensionManager } from '../../services/extensions/extension-manager.js';
import { extensionListDomain } from '../../services/extensions/http-capabilities/extension-list-capabilities.js';
import { extensionPersonDomain } from '../../services/extensions/http-capabilities/extension-person-capabilities.js';
import { personActivityActor } from '../../services/record/activity/activity-actor.js';
import '../../__tests__/wire-member-directory.js';
import '../../startup/__tests__/wire-person-gate.js';

const LOCAL = `localhost:${env.DORKOS_PORT}`;
const OTHER = 'clips';
const target = swappableServer();

/** Every route a mini app has right under its id, as `[method, word]`. The removal goes last. */
const DOORS = census.routes
  .flatMap((entry) => {
    const match = /^([A-Z]+) \/api\/extensions\/:id\/([\w-]+)$/.exec(entry);
    return match ? [[match[1]!, match[2]!] as const] : [];
  })
  .sort(([, a], [, b]) => Number(a === 'installation') - Number(b === 'installation'));

let home = '';
let manager: ExtensionManager;

beforeAll(async () => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ext-called-media-')));
  for (const id of ['media', OTHER]) {
    const dir = path.join(home, 'extensions', id);
    fs.mkdirSync(dir, { recursive: true });
    const settings = [{ key: 'size', type: 'number', label: 'Size', default: 3 }];
    fs.writeFileSync(
      path.join(dir, 'extension.json'),
      JSON.stringify({ id, name: 'Fixture', version: '1.0.0', serverCapabilities: { settings } })
    );
    fs.writeFileSync(path.join(dir, 'index.ts'), 'export function activate() {}\n');
  }
  initConfigManager(home);
  const db = createDb(path.join(home, 'auth.db'));
  runMigrations(db);
  initAuth(db, home);
  manager = new ExtensionManager(home, []);
  await manager.initialize(null);
  const capabilities = composeRegistry([extensionPersonDomain, extensionListDomain], {
    logger: noopLogger,
    extensionPersonDeps: {
      manager,
      dorkHome: home,
      broadcastReloaded: () => {},
      resolveProject: () => Promise.resolve(null),
      personActor: personActivityActor,
    },
  });
  target.mount(
    frontDoorListener(
      composeFrontDoor(new MainRequestAdmission(), {
        capabilities,
        extensions: { manager, dorkHome: home, getCwd: () => null },
      })
    )
  );
});

afterAll(async () => {
  await manager.whenIdle();
  await manager.whenSkillsSettled();
  fs.rmSync(home, { recursive: true, force: true });
});

/** What one app's route answers, with the app's id and its files' digest taken out. */
async function answer(method: string, id: string, word: string) {
  const verb = method.toLowerCase() as 'get' | 'post' | 'put' | 'delete';
  const call = request(target.server)
    [verb](`/api/extensions/${id}/${word}`)
    .set({ host: LOCAL, origin: `http://${LOCAL}` });
  const res = await (method === 'GET' ? call : call.send({}));
  const body = res.text.replaceAll(id, '<id>').replace(/sha256:[0-9a-f]{64}/g, '<digest>');
  return { status: res.status, body };
}

describe('a mini app called `media`', () => {
  it('gets its own settings, and a ticket path gets the video route', async () => {
    const settings = await answer('GET', 'media', 'settings');
    expect(settings.status).toBe(200);
    expect(JSON.parse(settings.body)).toMatchObject([{ key: 'size', value: 3 }]);
    const ticket = await answer('GET', 'media', 'A'.repeat(43));
    expect(ticket.status).toBe(404);
    expect(ticket.body).toContain('This video link has expired.');
  });

  it.each(DOORS)('%s /api/extensions/:id/%s answers it as any other app', async (method, word) => {
    const other = await answer(method, OTHER, word);
    const media = await answer(method, 'media', word);
    expect(media).toEqual(other);
  });
});
