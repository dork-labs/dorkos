/**
 * A person's yes to a mini app's code, its project settings and its saved data, by path and by id
 * (DOR-4978): the same bar, the same hold and the same refusals whichever door is used, and
 * nothing runs when what the person confirmed changed under the sheet. What each path answers in
 * full is covered beside its route (`routes/__tests__/extensions-load-approval.test.ts`,
 * `extensions-approval-set.test.ts`, `extension-decisions.test.ts`).
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';

import { env } from '../../../../env.js';
import { honoGroupListener } from '../../../../http/__tests__/hono-group-listener.js';
import {
  approvalConfirmationRoutes,
  finishApprovalForTest,
} from '../../../../routes/__tests__/approval-confirmation-driver.js';
import { setTestOwner } from '../../../../routes/__tests__/test-owner.js';
import { initConfigManager } from '../../../core/config-manager.js';
import { resetHeldStepUpsForTests } from '../../../core/auth/step-up/step-up-holds.js';
import { markIngress } from '../../../core/remote/ingress-mark.js';
import type { ExtensionManager } from '../../extension-manager.js';
import { CapabilityToolError } from '../../../core/capabilities/capability-definition.js';
import { allowingIsHeld, settingsChangeIsHeld } from '../extension-power-hold.js';
import { projectSettingsStore } from '../../inbox/extension-project-settings.js';
import { extensionDoorRoutes } from './extension-doors-fixture.js';

const ORIGIN = `http://localhost:${env.DORKOS_PORT}`;
const COPY = { path: '/made-up/ext', version: '1.0.0', expectedDigest: 'digest-1' };
const VALUE = { autonomy: 'always' };

const target = swappableServer();
let home: string;
let digest: string;
let version: string;
let root: string;
let setUpIn: string[];
let via: 'lan' | 'own-tunnel' | undefined;
let sessionId: string | undefined;
let broken: boolean;
const approveToRun = vi.fn();
const emit = vi.fn(async (_entry: Record<string, unknown>) => {});

/** Both doors of one capability, by its id. */
const DOORS = {
  approve: [
    ['put', '/api/extensions/my-ext/run-approval', COPY],
    ['post', '/api/capabilities/extensions.approve_run/invoke', { id: 'my-ext', ...COPY }],
  ],
  settings: [
    [
      'put',
      '/api/extensions/my-ext/project-settings',
      { project: '/made-up/project/src', value: VALUE },
    ],
    [
      'post',
      '/api/capabilities/extensions.set_project_settings/invoke',
      { id: 'my-ext', project: '/made-up/project/src', value: VALUE },
    ],
  ],
} as const;

type Door = readonly [method: 'put' | 'post', url: string, body: object];
const call = ([method, url, body]: Door, headers: Record<string, string> = {}) =>
  request(target.server)
    [method](url)
    .set({ Origin: ORIGIN, ...headers })
    .send(body);
const savedSettings = () => fs.existsSync(path.join(home, 'extension-data', 'my-ext'));

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ext-moved-doors-')));
  initConfigManager(home);
  digest = 'digest-1';
  version = '1.0.0';
  root = '/made-up/project';
  setUpIn = ['/made-up/project', '/made-up/other'];
  via = undefined;
  sessionId = 'made-up';
  broken = false;
  emit.mockClear();
  resetHeldStepUpsForTests();
  const record = () => ({
    id: 'my-ext',
    origin: 'user',
    scope: 'global',
    path: COPY.path,
    currentDigest: digest,
    manifest: { id: 'my-ext', name: 'My Extension', version },
  });
  approveToRun.mockReset().mockImplementation(async () => record());
  const manager = {
    get: (id: string) => {
      if (broken) throw new Error('made-up-raw-marker');
      return id === 'my-ext' ? record() : undefined;
    },
    approveToRun,
    trustOfferFor: () => null,
  } as unknown as Partial<ExtensionManager>;
  target.mount(
    honoGroupListener(
      [
        {
          path: '/',
          routes: extensionDoorRoutes(manager, {
            dorkHome: home,
            activity: { emit } as never,
            resolveProject: async () => ({ root, name: path.basename(root) }),
            projectsOf: async () =>
              setUpIn.map((known) => ({ root: known, name: path.basename(known) })),
          }),
        },
        { path: '/api/step-up', routes: approvalConfirmationRoutes(ORIGIN) },
      ],
      {
        before: async (c, next) => {
          if (via) markIngress(c.env.incoming, via);
          c.set('user', {
            userId: 'owner',
            credential: 'cookie',
            ...(sessionId ? { sessionId } : {}),
          } as never);
          await next();
        },
      }
    )
  );
});
afterEach(() => {
  setTestOwner(null);
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('every door', () => {
  it.each([...DOORS.approve, ...DOORS.settings])('refuses an agent on %s %s', async (...door) => {
    const refused = await call(door, { 'x-dorkos-agent': 'made-up-agent' });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('person_only');
    expect(approveToRun).not.toHaveBeenCalled();
    expect(savedSettings()).toBe(false);
  });

  it.each([...DOORS.approve, ...DOORS.settings])(
    'refuses the network on %s %s',
    async (...door) => {
      via = 'lan';
      setTestOwner('owner');
      const refused = await call(door);
      expect(refused.status).toBe(403);
      expect(refused.body.heldActionId).toBeUndefined();
      expect(approveToRun).not.toHaveBeenCalled();
      expect(savedSettings()).toBe(false);
    }
  );
});

// The bar and the network list refuse such a call first; the hold still answers for itself.
describe.each([allowingIsHeld, settingsChangeIsHeld])('the hold %o', (isHeld) => {
  const refuse = (code: string) => new CapabilityToolError({ code });
  const callerFacts = { atThisComputer: false, signedInSession: true, goesOnWithoutSheet: false };

  it('refuses a call from the network, or one that cannot say it is not', () => {
    for (const fromNetwork of [true, undefined]) {
      const call = { fromNetwork, callerFacts } as Parameters<typeof isHeld>[0];
      expect(() => isHeld(call, refuse)).toThrow(
        expect.objectContaining({ payload: { code: 'EXTENSION_YES_FROM_NETWORK' } })
      );
    }
  });

  it('refuses a call that carries no caller facts', () => {
    const call = { fromNetwork: false } as Parameters<typeof isHeld>[0];
    expect(() => isHeld(call, refuse)).toThrow(
      expect.objectContaining({ payload: { code: 'EXTENSION_YES_NEEDS_SIGN_IN' } })
    );
  });
});

describe('from another device with no signed-in session', () => {
  it.each([...DOORS.approve, ...DOORS.settings])(
    'holds nothing on %s %s and asks for a sign-in',
    async (...door) => {
      via = 'own-tunnel';
      sessionId = undefined;
      setTestOwner('owner');
      const refused = await call(door);
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({
        code: 'person_only',
        detail: 'Sign in to DorkOS to decide an approval.',
      });
      expect(approveToRun).not.toHaveBeenCalled();
      expect(savedSettings()).toBe(false);
    }
  );
});

describe('a yes to its code', () => {
  it.each(DOORS.approve)('runs at once on %s %s while no owner exists', async (...door) => {
    expect((await call(door)).status).toBe(200);
    expect(approveToRun).toHaveBeenCalledTimes(1);
  });

  it.each(DOORS.approve)('waits for the person on %s %s, then runs as them', async (...door) => {
    setTestOwner('owner');
    const held = await call(door);
    expect(held.status).toBe(428);
    expect(approveToRun).not.toHaveBeenCalled();
    expect((await finishApprovalForTest(target.server, held, ORIGIN)).status).toBe(200);
    expect(approveToRun).toHaveBeenCalledWith('my-ext', { expectedDigest: 'digest-1' });
    expect(emit.mock.calls.map(([entry]) => entry)).toMatchObject([
      { actorType: 'user', actorLabel: 'You', resourceId: 'my-ext' },
    ]);
  });

  it.each(DOORS.approve)('runs nothing when the files changed on %s %s', async (...door) => {
    setTestOwner('owner');
    const held = await call(door);
    digest = 'digest-2';
    await expect(finishApprovalForTest(target.server, held, ORIGIN)).rejects.toThrow();
    expect(approveToRun).not.toHaveBeenCalled();
  });

  it.each(DOORS.approve)('answers a failure in its own words on %s %s', async (...door) => {
    approveToRun.mockRejectedValue(new Error('made-up-raw-marker'));
    const failed = await call(door);
    expect(failed.status).toBe(500);
    expect(failed.body.detail).toBe('Couldn’t allow the extension. Try again.');
    expect(JSON.stringify(failed.body)).not.toContain('made-up-raw-marker');
  });
});

describe('its settings for one project', () => {
  it.each(DOORS.settings)('saves at once at this computer on %s %s', async (...door) => {
    setTestOwner('owner');
    expect((await call(door)).status).toBe(door[0] === 'put' ? 204 : 200);
    expect(savedSettings()).toBe(true);
    expect(emit.mock.calls.map(([entry]) => entry)).toMatchObject([
      {
        actorType: 'user',
        actorLabel: 'You',
        eventType: 'config.extension_project_settings_updated',
        summary: 'My Extension settings for project changed',
      },
    ]);
  });

  it.each(DOORS.settings)('says it is not set up there first on %s %s', async (...door) => {
    setTestOwner('owner');
    setUpIn = [];
    for (const from of [undefined, 'own-tunnel'] as const) {
      for (const session of ['made-up', undefined]) {
        via = from;
        sessionId = session;
        const refused = await call(door);
        expect(refused.status).toBe(404);
        expect(refused.body.detail).toBe('My Extension is not set up in that project.');
      }
    }
    expect(savedSettings()).toBe(false);
  });

  /** Ask from another device, and answer what the confirm says once `meanwhile` happened. */
  async function confirmAfter(door: Door, meanwhile: () => void) {
    via = 'own-tunnel';
    setTestOwner('owner');
    const held = await call(door);
    expect(held.status).toBe(428);
    expect(savedSettings()).toBe(false);
    meanwhile();
    return finishApprovalForTest(target.server, held, ORIGIN);
  }

  it.each(DOORS.settings)(
    'saves to the project it was asked for when the folder moved, on %s %s',
    async (...door) => {
      const saved = await confirmAfter(door, () => {
        root = '/made-up/other';
      });
      expect(saved.status).toBe(door[0] === 'put' ? 204 : 200);
      const store = projectSettingsStore(home);
      expect((await store.read('my-ext', '/made-up/project'))?.value).toEqual(VALUE);
      expect(await store.read('my-ext', '/made-up/other')).toBeNull();
      expect(emit.mock.calls.map(([entry]) => entry)).toMatchObject([
        { actorLabel: 'You', summary: 'My Extension settings for project changed' },
      ]);
    }
  );

  it.each(DOORS.settings)(
    'saves nothing when the mini app left the project before the confirm on %s %s',
    async (...door) => {
      const refused = await confirmAfter(door, () => {
        setUpIn = ['/made-up/other'];
      });
      expect(refused.status).toBe(404);
      expect(refused.body).toMatchObject({ detail: 'That project is no longer available.' });
      expect(savedSettings()).toBe(false);
    }
  );

  it.each(DOORS.settings)(
    'saves nothing when the mini app changed before the confirm on %s %s',
    async (...door) => {
      const confirming = confirmAfter(door, () => {
        version = '2.0.0';
      });
      await expect(confirming).rejects.toThrow('precondition_failed');
      expect(savedSettings()).toBe(false);
    }
  );

  it('goes by the path, whatever id the body carries', async () => {
    setTestOwner('owner');
    const [method, url, body] = DOORS.settings[0];
    expect((await call([method, url, { ...body, id: 'another-app' }])).status).toBe(204);
    expect(savedSettings()).toBe(true);
    expect(fs.existsSync(path.join(home, 'extension-data', 'another-app'))).toBe(false);
  });
});

describe('what it saved', () => {
  it.each([
    ['data', 'Couldn’t read the extension’s data. Try again.'],
    ['prefs', 'DorkOS hit an error. It’s in the server log.'],
  ])('answers a failure reading %s in its own words', async (file, detail) => {
    broken = true;
    const failed = await request(target.server).get(`/api/extensions/my-ext/${file}`);
    expect(failed.status).toBe(500);
    expect(failed.body).toMatchObject({ code: 'internal_error', detail });
  });

  it.each(['data', 'prefs'])('reads %s on both doors', async (file) => {
    const byId = () =>
      request(target.server)
        .post(`/api/capabilities/extensions.get_${file}/invoke`)
        .send({ id: 'my-ext' });
    const byPath = () => request(target.server).get(`/api/extensions/my-ext/${file}`);
    expect((await byPath()).status).toBe(204);
    const none = await byId();
    expect([none.status, none.body]).toEqual([200, null]);
    const folder = path.join(home, 'extension-data', 'my-ext');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, `${file}.json`), '{"note":"kept"}');
    expect((await byPath()).body).toEqual({ note: 'kept' });
    expect((await byId()).body).toEqual({ note: 'kept' });
  });
});
