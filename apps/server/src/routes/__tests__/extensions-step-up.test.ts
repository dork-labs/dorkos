/**
 * Settings → Extensions for "Confirm it's you" (DOR-3234, Must 3): the risk
 * list, and moving a mini app out of an agent's folder, which only a person
 * may do, only for a mini app in an agent's folder, and never for a plugin's.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../services/core/config-manager.js', () => ({
  configManager: {
    get: vi.fn((key: string) => (key === 'auth' ? { enabled: false } : undefined)),
    set: vi.fn(),
    onChange: vi.fn(() => () => undefined),
  },
}));
vi.mock('../../services/core/auth/session-gate.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/auth/session-gate.js')>()),
  decideSessionGate: vi.fn(async () => ({ allowed: true })),
}));

import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import type { ExtensionRecord } from '@dorkos/extension-api';

import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import {
  currentStepUpExtensionRisks,
  setStepUpExtensionRiskInputs,
  stepUpRiskInputsReady,
} from '../../services/extensions/step-up/step-up-extension-risk.js';
import {
  beginFirstStart,
  waitForExtensions,
} from '../../services/extensions/boot/extension-readiness.js';
import { holdStepUp } from '../../services/core/auth/step-up/step-up-holds.js';
import { createStepUpRoutes } from '../step-up.js';
import { extensionDoorRoutes } from '../../services/extensions/http-capabilities/__tests__/extension-doors-fixture.js';

const target = swappableServer();
const OWN_ORIGIN = 'http://localhost:4242';

let root: string;
let agentHome: string;
let dorkHome: string;
let records: ExtensionRecord[];
const reload = vi.fn(async () => []);

function record(id: string, folder: string, extra: Partial<ExtensionRecord> = {}): ExtensionRecord {
  return {
    id,
    manifest: { id, name: 'Social queue' },
    status: 'active',
    scope: 'local',
    origin: 'user',
    path: folder,
    realPath: folder,
    // From a source the person trusts outright, so its bundle is served.
    trustedOrigin: { plugin: 'kit', source: 'made-up/kit' },
    ...extra,
  } as unknown as ExtensionRecord;
}

/** What the step-up risk check reads: the records, approvals and agents above. */
function riskInputs() {
  return {
    records,
    extensions: {
      approvedToRun: [],
      approvedSources: {},
      trustedSources: [{ source: 'made-up/kit', trustedAt: '2026-11-01T00:00:00.000Z' }],
    },
    agents: [{ path: agentHome, name: 'dorkos-marketing' }],
  };
}

const emit = vi.fn(async () => undefined);
const broadcastReloaded = vi.fn();

function app() {
  // Both are on the capability mount (DOR-4978): the list, and `extensions.move_out`.
  return target.mount(
    honoGroupListener([
      {
        path: '/',
        routes: extensionDoorRoutes(
          { listRecords: () => records, reload },
          { dorkHome, broadcastReloaded, activity: { emit } as never }
        ),
      },
    ])
  );
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ext-step-up-')));
  agentHome = path.join(root, 'agent');
  dorkHome = path.join(root, 'dork');
  const folder = path.join(agentHome, '.dork', 'extensions', 'social-queue');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'extension.json'), '{}');
  records = [record('social-queue', folder)];
  setStepUpExtensionRiskInputs(riskInputs);
  reload.mockClear();
  emit.mockClear();
  broadcastReloaded.mockClear();
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('the step-up risk list', () => {
  it('names each loaded mini app that keeps confirming off', async () => {
    const res = await request(app()).get('/api/extensions/step-up-risks');
    expect(res.body).toEqual({
      risks: [
        {
          id: 'social-queue',
          name: 'Social queue',
          reason: 'agent-folder',
          agentName: 'dorkos-marketing',
        },
      ],
    });
  });
});

describe('POST /api/extensions/:id/move-out', () => {
  it('moves it for a person, and rescans', async () => {
    const res = await request(app())
      .post('/api/extensions/social-queue/move-out')
      .set('Origin', OWN_ORIGIN);
    expect(res.status).toBe(200);
    expect(fs.existsSync(path.join(dorkHome, 'extensions', 'social-queue', 'extension.json'))).toBe(
      true
    );
    expect(reload).toHaveBeenCalledTimes(1);
    expect(res.body).toEqual({
      ok: true,
      movedTo: path.join(dorkHome, 'extensions', 'social-queue'),
    });
    expect(emit).toHaveBeenCalledExactlyOnceWith({
      actorType: 'user',
      actorLabel: 'You',
      category: 'config',
      eventType: 'config.extension_moved',
      resourceType: 'extension',
      resourceId: 'social-queue',
      resourceLabel: 'Social queue',
      summary: 'Moved Social queue out of dorkos-marketing’s folder',
    });
    expect(broadcastReloaded).toHaveBeenCalledExactlyOnceWith(['social-queue']);
  });

  it('refuses an agent, and moves nothing', async () => {
    const res = await request(app())
      .post('/api/extensions/social-queue/move-out')
      .set('Origin', OWN_ORIGIN)
      .set('X-DorkOS-Agent', 'agent-1');
    expect(res.status).toBe(403);
    expect(fs.existsSync(path.join(dorkHome, 'extensions', 'social-queue'))).toBe(false);
  });

  it('refuses a mini app that is not in an agent’s folder', async () => {
    const elsewhere = path.join(dorkHome, 'extensions', 'notes');
    fs.mkdirSync(elsewhere, { recursive: true });
    records = [record('notes', elsewhere)];
    const res = await request(app())
      .post('/api/extensions/notes/move-out')
      .set('Origin', OWN_ORIGIN);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'conflict' });
  });

  it('refuses a plugin’s copy', async () => {
    records = [record('social-queue', records[0]!.path, { sourcePlugin: 'some-plugin' })];
    const res = await request(app())
      .post('/api/extensions/social-queue/move-out')
      .set('Origin', OWN_ORIGIN);
    expect(res.status).toBe(409);
    expect(fs.existsSync(records[0]!.path)).toBe(true);
  });
});

// The first extension scan runs behind the open port: until it is done, which
// mini apps are loaded is unknown, so the sheet never offers a password
// without the risk check (Security, Must 3).
describe('"Confirm it\u2019s you" while the first extension scan runs', () => {
  const SESSION = 'sess-made-up';
  const checkPassword = vi.fn(async () => 'ok' as const);

  /** The step-up routes, reading the risks once a stand-in manager's first start allows. */
  function stepUpApp(manager: object, waitMs: number) {
    setStepUpExtensionRiskInputs(
      riskInputs,
      async () => (await waitForExtensions(manager as never, waitMs)) !== 'starting'
    );
    return target.mount(
      honoGroupListener(
        {
          path: '/api/step-up',
          routes: createStepUpRoutes({
            ownerId: () => 'user_owner',
            checkPassword,
            minPasswordLength: async () => 1,
            setOwnerPassword: async () => undefined,
            trustedOrigins: () => [OWN_ORIGIN],
            extensionRisks: currentStepUpExtensionRisks,
            extensionRisksReady: stepUpRiskInputsReady,
          }),
        },
        {
          before: async (c, next) => {
            c.set('user', { userId: 'user_owner', credential: 'cookie', sessionId: SESSION });
            await next();
          },
        }
      )
    );
  }

  /** A held action this browser may confirm. */
  function held(): string {
    return holdStepUp(
      {
        kind: 'extension.grant',
        target: 'made-up-board',
        input: { id: 'made-up-board' },
        reason: 'Allow Made-up Board to run.',
        commit: async () => ({ status: 200, body: {} }),
      },
      SESSION
    ).heldActionId;
  }

  it('offers no password while the scan never finishes: it says to try again', async () => {
    const manager = {};
    void beginFirstStart(manager, () => new Promise<void>(() => undefined));

    const res = await request(stepUpApp(manager, 20)).get(`/api/step-up/${held()}`);

    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: 'temporarily_unavailable' });
    expect(res.body).not.toHaveProperty('methods');
  });

  it('takes no password while the scan never finishes, and checks none', async () => {
    const manager = {};
    void beginFirstStart(manager, () => new Promise<void>(() => undefined));
    checkPassword.mockClear();

    const res = await request(stepUpApp(manager, 20))
      .post(`/api/step-up/${held()}/password`)
      .set('Origin', OWN_ORIGIN)
      .set('Sec-Fetch-Site', 'same-origin')
      .send({ password: 'made-up-password' });

    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: 'temporarily_unavailable' });
    expect(res.body).not.toHaveProperty('methods');
    expect(checkPassword).not.toHaveBeenCalled();
  });

  it('once the scan is done, a risky loaded mini app keeps the password off', async () => {
    const manager = {};
    let finish!: () => void;
    void beginFirstStart(manager, () => new Promise<void>((resolve) => (finish = resolve)));
    const server = stepUpApp(manager, 5_000);

    const answer = request(server)
      .get(`/api/step-up/${held()}`)
      .then((res) => res);
    await new Promise((resolve) => setTimeout(resolve, 20));
    finish();
    const res = await answer;

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      methods: [],
      passwordUnavailable: 'extension-risk',
      blockedBy: [{ id: 'social-queue', reason: 'agent-folder' }],
    });
  });
});
