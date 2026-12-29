/**
 * A key a person types goes to the service that keeps or tries it and nowhere else (DOR-4978):
 * not into an answer, a held action, the log, the audit log or the Activity feed, on the
 * capability's own path and by id, whether the call works, is refused or fails. The held copy
 * goes when the hold does. A caller a door is not for is refused by id as on the path.
 *
 * @vitest-environment node
 */
import { STEP_UP_TTL_MS } from '@dorkos/shared/step-up';
import { inspect } from 'node:util';
import { createDb, runMigrations, user as userTable } from '@dorkos/db';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { Hono } from 'hono';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../env.js';
import type { ApiEnv } from '../../http/api-chain.js';
import { logger } from '../../lib/logger.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import {
  peekHeldStepUp,
  resetHeldStepUpsForTests,
} from '../../services/core/auth/step-up/step-up-holds.js';
import { composeRegistry, type CapabilityDeps } from '../../services/core/capabilities/index.js';
import { runtimeReadsDomain } from '../../services/core/runtime-doors/runtime-read-capabilities.js';
import {
  setRuntimeSetupPort,
  type RuntimeSetupPort,
} from '../../services/core/runtime-doors/runtime-setup/runtime-setup-port.js';
import { connectionEventDomain } from '../../services/connectors/events/owner-event-capabilities.js';
import { providerKeyDomain } from '../../services/connectors/provider-keys/provider-key-capabilities.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';
import { watchForSecrets, type SecretWatch } from './secret-watch.js';

const MARKER = 'made-up-northwind-key-7731';
const ADDRESS = 'https://models.northwind.example';
const INFERENCE = {
  source: 'local',
  provider: 'made-up',
  protocol: 'openai-responses',
  endpoint: 'http://127.0.0.1:4444/v1',
  model: 'made-up-model',
  contextWindow: 8192,
  maxOutputTokens: 100,
};

const done = <T>(result: T) => ({ kind: 'done' as const, result });
const port = {
  saveDoeKey: vi.fn(async (..._args: unknown[]): Promise<unknown> => done(undefined)),
  saveKey: vi.fn(async (..._args: unknown[]): Promise<unknown> => done({ ref: 'file:made-up' })),
  saveOpenRouterKey: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ ok: true })),
  saveProviderKey: vi.fn(async (..._args: unknown[]): Promise<unknown> =>
    done({ ref: 'file:made-up' })
  ),
  checkKey: vi.fn(async (..._args: unknown[]): Promise<unknown> => done({ ok: true })),
  checkProviderKey: vi.fn(async (..._args: unknown[]): Promise<unknown> => done({ ok: true })),
};
const put = vi.fn(async (..._args: unknown[]): Promise<unknown> => 'file:made-up');
const configure = vi.fn(async (..._args: unknown[]): Promise<unknown> => SOURCE);
const SOURCE = { setupMode: 'byo_webhook', configured: true, endpoint: null, reason: null };

const db = createDb(':memory:');
runMigrations(db);
const OWNER = { kind: 'local_install', installationId: 'northwind-install' } as const;
const DEPS = {
  logger,
  providerKeyDeps: {
    bootstrapper: {
      credentialNameFor: (name: string) => (name === 'composio' ? 'composio.apiKey' : undefined),
      reload: async (type: string) => ({ type, configured: true }),
      listStatuses: async () => [],
      appConnections: async () => ({ ways: [] }),
    },
    credentialStore: { put, delete: async () => undefined },
  },
  connectionOwnerDeps: {
    cloudRefusalCode: () => undefined,
    events: {
      store: {
        db,
        connection: () => ({ providerInstanceId: 'provider-a', mode: 'byo', toolkit: 'gmail' }),
      },
      settings: { configure },
    },
  },
} as unknown as CapabilityDeps;
const PORTS = {
  accountDecision: {
    resolveOwner: () => OWNER,
    loginEnabled: () => true,
    trustedOrigins: () => [`http://localhost:${env.DORKOS_PORT}`],
    isAccountOwner: () => true,
  },
  prechecks: { 'connector-store': () => undefined },
};
const DOMAINS = [runtimeReadsDomain, providerKeyDomain, connectionEventDomain];

/** One door that takes a key: the body its path takes, its input by id, and what gets the key. */
interface KeyDoor {
  readonly id: string;
  readonly method: 'post' | 'put';
  readonly url: string;
  readonly body: (key: string) => object;
  readonly input: (key: string) => object;
  readonly work: ReturnType<typeof vi.fn>;
  readonly waits: boolean;
  /** Whether any program at this computer may call it, as on its path. */
  readonly open?: true;
}

const PROVIDER = { providerId: 'made-up', baseURL: ADDRESS };
const secret = (key: string) => ({ secret: key });
const doe = (key: string) => ({ inference: INFERENCE, secret: key });
const service = (key: string) => ({ ...PROVIDER, secret: key });
const source = (key: string) => ({ webhookSecret: key, publicOrigin: ADDRESS });

const DOORS: readonly KeyDoor[] = [
  {
    id: 'runtimes.save_doe_key',
    method: 'post',
    url: '/api/runtimes/doe/credential',
    body: doe,
    input: doe,
    work: port.saveDoeKey,
    waits: false,
  },
  {
    id: 'runtimes.save_key',
    method: 'post',
    url: '/api/runtimes/claude-code/credential',
    body: secret,
    input: (key) => ({ runtime: 'claude-code', secret: key }),
    work: port.saveKey,
    waits: true,
  },
  {
    id: 'runtimes.save_openrouter_key',
    method: 'post',
    url: '/api/runtimes/opencode/openrouter/key',
    body: (key) => ({ key }),
    input: (key) => ({ key }),
    work: port.saveOpenRouterKey,
    waits: true,
  },
  {
    id: 'runtimes.save_provider_key',
    method: 'post',
    url: '/api/runtimes/opencode/provider/credential',
    body: service,
    input: service,
    work: port.saveProviderKey,
    waits: true,
  },
  {
    id: 'runtimes.check_key',
    method: 'post',
    url: '/api/runtimes/claude-code/credential/checks',
    body: secret,
    input: (key) => ({ runtime: 'claude-code', secret: key }),
    work: port.checkKey,
    waits: false,
    open: true,
  },
  {
    id: 'runtimes.check_provider_key',
    method: 'post',
    url: '/api/runtimes/opencode/provider/credential/checks',
    body: service,
    input: service,
    work: port.checkProviderKey,
    waits: false,
    open: true,
  },
  {
    id: 'connectors.save_provider_key',
    method: 'put',
    url: '/api/connectors/providers/composio/credential',
    body: secret,
    input: (key) => ({ provider: 'composio', key: { secret: key } }),
    work: put,
    waits: true,
  },
  {
    id: 'connectors.configure_event_source',
    method: 'put',
    url: '/api/connectors/connections/connection-a/events/source',
    body: source,
    input: (key) => ({ connectionId: 'connection-a', source: source(key) }),
    work: configure,
    waits: true,
  },
];

let watch: SecretWatch;
/** What the last request still holds of its body, once it was answered. */
let bodyLeft: unknown;

const owner = frontDoorStepUpHarness(() => {
  const registry = composeRegistry(DOMAINS, DEPS, (call) => watch.observer(call));
  return [
    {
      path: '/',
      routes: new Hono<ApiEnv>()
        .use(async (c, next) => {
          await next();
          const { body } = c.env.incoming as { body?: unknown };
          bodyLeft = [body, c.get('body')];
        })
        .route('/api/capabilities', createCapabilitiesInvokeRoutes(registry, PORTS))
        .route(
          '/',
          createCapabilityHttpRoutes({
            registry: () => registry,
            capabilities: DOMAINS.flatMap((domain) => domain.capabilities),
            ports: PORTS,
          })
        ),
    },
  ];
});

let programKey: string;
beforeAll(async () => {
  setRuntimeSetupPort(port as unknown as RuntimeSetupPort);
  const userId = owner.db().select().from(userTable).get()!.id;
  const made = await owner.auth()!.api.createApiKey({ body: { userId, name: 'made-up' } });
  programKey = made.key;
});
afterAll(() => {
  setRuntimeSetupPort(undefined);
  db.$client.close();
});
beforeEach(() => {
  resetHeldStepUpsForTests();
  everyKeyReachesAll(PROGRAM_LEVELS['Full autonomy']);
  bodyLeft = 'no request yet';
  watch = watchForSecrets();
});
afterEach(() => {
  installProgramReach(null);
  watch.stop();
  vi.clearAllMocks();
});

/** The two ways to a door. */
const WAYS = ['path', 'id'] as const;
type Way = (typeof WAYS)[number];

/** A call to a door as the owner, not yet sent. */
const call = (door: KeyDoor, way: Way) =>
  way === 'path'
    ? owner.call(door.method, door.url)
    : owner.call('post', `/api/capabilities/${door.id}/invoke`);

/** Send a key through a door, as the owner. */
const send = async (door: KeyDoor, way: Way, key = MARKER) =>
  watch.saw(await call(door, way).send(way === 'path' ? door.body(key) : door.input(key)));

const EACH = DOORS.flatMap((door) => WAYS.map((way) => [door.id, way, door] as const));
const HELD = EACH.filter(([, , door]) => door.waits);

it('covers every capability here that takes a secret', () => {
  const taking = DOMAINS.flatMap((domain) => domain.capabilities)
    .filter((capability) => capability.surfaces.http?.secretBody)
    .map((capability) => capability.id);
  expect(taking.sort()).toEqual(DOORS.map((door) => door.id).sort());
});

describe.each(EACH)('%s, by its %s', (_id, way, door) => {
  it('hands the key to its service and leaves it nowhere else', async () => {
    const first = await send(door, way);
    expect(first.status).toBe(door.waits ? 428 : 200);
    expect(inspect(bodyLeft, { depth: null })).not.toContain(MARKER);
    if (door.waits) {
      expect(door.work).not.toHaveBeenCalled();
      const { heldActionId } = first.body;
      const answer = watch.saw(await owner.confirm(heldActionId));
      expect(answer.body).toMatchObject({ ok: true, status: 200 });
      expect(peekHeldStepUp(heldActionId)).toBeUndefined();
    }
    expect(door.work).toHaveBeenCalledOnce();
    expect(inspect(door.work.mock.calls, { depth: null })).toContain(MARKER);
    // The call left its row, so an empty list means something.
    expect(watch.written().audit).toContain(door.id);
    expect(watch.places(MARKER)).toEqual([]);
  });

  it('leaves it nowhere when the service fails with the key in its error', async () => {
    door.work.mockRejectedValueOnce(new Error(`could not use ${MARKER}`));
    const first = await send(door, way);
    const failed = door.waits
      ? watch.saw(await owner.confirm(first.body.heldActionId)).body
      : first;
    expect(failed.status).toBeGreaterThanOrEqual(500);
    expect(door.work).toHaveBeenCalledOnce();
    expect(watch.places(MARKER)).toEqual([]);
  });

  it('refuses it sent wrong, without repeating it', async () => {
    for (const wrong of [{ nested: MARKER }, [MARKER]]) {
      const sent = way === 'path' ? door.body(wrong as never) : door.input(wrong as never);
      const res = watch.saw(await call(door, way).send(sent));
      expect(res.status).toBe(400);
    }
    expect(door.work).not.toHaveBeenCalled();
    expect(watch.places(MARKER)).toEqual([]);
  });

  it('refuses an agent and a program where only a person may', async () => {
    const sent = way === 'path' ? door.body(MARKER) : door.input(MARKER);
    const callers = [
      { 'X-DorkOS-Agent': 'made-up' },
      { Cookie: '', Authorization: `Bearer ${programKey}` },
    ];
    for (const headers of callers) {
      const res = watch.saw(await call(door, way).set(headers).send(sent));
      if (door.open && 'Authorization' in headers) expect(res.status).toBe(200);
      else if (!door.open) expect([401, 403]).toContain(res.status);
      expect(res.body.heldActionId).toBeUndefined();
    }
    if (!door.open) expect(door.work).not.toHaveBeenCalled();
    expect(watch.places(MARKER)).toEqual([]);
  });
});

describe.each(EACH.filter(([, , door]) => door.open))(
  '%s with a key, by its %s',
  (_id, way, door) => {
    it.each(['Read only', 'Ask first', 'Act'] as const)('tries nothing at %s', async (level) => {
      everyKeyReachesAll(PROGRAM_LEVELS[level]);
      const res = watch.saw(
        await call(door, way)
          .set({ Cookie: '', Authorization: `Bearer ${programKey}` })
          .send(way === 'path' ? door.body(MARKER) : door.input(MARKER))
      );
      expect([res.status, res.text]).toEqual([403, expect.stringContaining('needs Full autonomy')]);
      expect(door.work).not.toHaveBeenCalled();
      expect(watch.places(MARKER)).toEqual([]);
    });
  }
);

describe.each(HELD)('%s waiting, asked by its %s', (_id, way, door) => {
  it.each([
    [
      'cancelled',
      async (id: string) => {
        expect((await owner.call('delete', `/api/step-up/${id}`)).status).toBeLessThan(300);
      },
    ],
    [
      'out of time',
      async (id: string) => {
        expect(peekHeldStepUp(id, Date.now() + STEP_UP_TTL_MS + 1)).toBeUndefined();
      },
    ],
  ])('drops the key when it is %s, and never uses it', async (_how, end) => {
    const { heldActionId } = (await send(door, way)).body;
    expect(peekHeldStepUp(heldActionId)).toBeDefined();
    await end(heldActionId);
    expect(peekHeldStepUp(heldActionId)).toBeUndefined();
    const late = watch.saw(await owner.confirm(heldActionId));
    expect(late.status).toBeGreaterThanOrEqual(400);
    expect(door.work).not.toHaveBeenCalled();
    expect(watch.places(MARKER)).toEqual([]);
  });
});

describe('what a sheet and a refusal say', () => {
  const door = (id: string) => DOORS.find((each) => each.id === id)!;

  it('names the address a service’s key would be sent to', async () => {
    await send(door('runtimes.save_provider_key'), 'path');
    expect(watch.written().holds).toContain(`made-up at ${ADDRESS}`);
  });

  it.each(WAYS)('answers a service’s own no by its %s, and logs none of it', async (way) => {
    const said = 'Northwind did not take this key.';
    port.checkKey.mockResolvedValueOnce({ kind: 'refused', status: 400, said });
    const res = await send(door('runtimes.check_key'), way);
    expect([res.status, res.body]).toEqual([400, expect.objectContaining({ detail: said })]);
    expect(watch.written().log).not.toContain(said);
  });

  it.each(WAYS)('asks for the saved key by its %s without naming one', async (way) => {
    const runtime = door('runtimes.check_key');
    const provider = door('runtimes.check_provider_key');
    expect(
      (await call(runtime, way).send(way === 'path' ? {} : { runtime: 'claude-code' })).status
    ).toBe(200);
    expect(port.checkKey).toHaveBeenCalledExactlyOnceWith('claude-code', null);
    expect((await call(provider, way).send(PROVIDER)).status).toBe(200);
    // The address goes with the ask, so the store can hold the saved key to its own.
    expect(port.checkProviderKey).toHaveBeenCalledExactlyOnceWith({ ...PROVIDER, secret: null });
  });
});
