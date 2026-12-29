/**
 * `POST /api/extensions/:id/start-work` (spec `flow-multiproject` §7.7,
 * §11.3): what `api.startWork` calls. A person's request starts one chat and
 * answers its id; an agent-headed request, a cross-site one, and every rule's
 * refusal start nothing and answer the refusal's code.
 *
 * Every person-bar case carries the residual the bar documents: with Require
 * login off, a local caller that does not name itself an agent passes.
 */
import { describe, it, expect, vi, onTestFinished, beforeEach, afterEach, afterAll } from 'vitest';

const state = vi.hoisted(() => ({ authEnabled: false }));

vi.mock('../../services/core/config-manager.js', () => ({
  configManager: {
    get: (key: string) =>
      key === 'auth'
        ? { enabled: state.authEnabled }
        : { enabled: [], disabled: [], approvedToRun: [] },
    set: () => {},
  },
}));
vi.mock('../../env.js', () => ({ env: { DORKOS_PORT: 7777 } }));
vi.stubEnv('VITE_PORT', '7779');
// CORS lets this test origin through, so it reaches the route's own origin
// bar, which judges against the server's static set and not this list.
vi.stubEnv('DORKOS_CORS_ORIGIN', 'https://evil.example');
// The session gate lets every request through: these cases are about the
// route's own bar, and each one sets the user the gate would have proved
// (`before` below), as the Express version stubbed `res.locals.user`.
vi.mock('../../services/core/auth/session-gate.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/auth/session-gate.js')>()),
  decideSessionGate: vi.fn(async () => ({ allowed: true })),
}));
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import {
  createRunRecord,
  type RunRecord,
  type RunRecordOptions,
} from '../../services/runs/index.js';
import {
  extensionComputer,
  extensionHome,
} from '../../services/runs/__tests__/extension-start-computer.fixture.js';
import { RunAnnouncer } from '../../services/runs/run-view.js';
import type { ProjectInfo } from '@dorkos/extension-api/server';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { extensionDoorRoutes } from '../../services/extensions/http-capabilities/__tests__/extension-doors-fixture.js';
import {
  onSessionStartRecorded,
  SessionStartedByStore,
} from '../../services/conversations/chat-origin/session-started-by-store.js';
import { StartWorkService, setStartWorkService } from '../../services/extensions/start-work.js';

const target = swappableServer();
const server = target.server;
const TRUSTED_ORIGIN = 'http://localhost:7777';

afterAll(() => vi.unstubAllEnvs());

const BODY = {
  project: '/repos/dorkos',
  prompt: 'Say hello, then stop.',
  title: 'Saying hello in dorkos',
  reason: 'You asked for a hello',
};

const DORKOS: ProjectInfo = {
  root: '/repos/dorkos',
  name: 'dorkos',
  originRepo: null,
  lastSeenAt: '',
};

let store: SessionStartedByStore;
let db: ReturnType<typeof createTestDb>;
let record: RunRecord;
/** Every start the turn port was asked for. */
let launches: StartTurnInput[];
let signedInUser: { userId: string; credential: 'cookie' } | undefined;
let statusOf: Record<string, string>;
/** The folder whose agent is paused, when one is (what the pause service would say). */
let pausedFolder: string | undefined;

function usePort(opts: Pick<RunRecordOptions, 'computer' | 'extensionStarts'> = {}) {
  record = createRunRecord(db, {
    ...opts,
    epoch: '01BOOTEPOCHROUTESTART00000',
    admission: {
      admission: {
        pausedAgent: (_agentId, cwd) => (cwd === pausedFolder ? { name: 'Ana' } : undefined),
        machineFull: () => false,
      },
    },
  });
  launches = [];
  const start = record.port.start.bind(record.port);
  vi.spyOn(record.port, 'start').mockImplementation((input, opts) => {
    launches.push(input);
    return start(input, opts);
  });
}

beforeEach(() => {
  db = createTestDb();
  pausedFolder = undefined;
  usePort();
  state.authEnabled = false;
  signedInUser = undefined;
  statusOf = { hello: 'compiled', off: 'disabled' };
  store = new SessionStartedByStore(db);
  setStartWorkService(
    new StartWorkService({
      port: () => record.port,
      store,
      projects: {
        rootWithin: async (dir: string) => (dir.startsWith('/repos/dorkos') ? DORKOS.root : null),
        listForExtension: async () => [],
        list: async () => [DORKOS],
      },
      extensionName: (id) => (id === 'hello' ? 'Hello World' : id),
      runningSessionIds: () => [],
      defaultRuntime: () => 'test-mode',
      rename: async () => undefined,
    })
  );
  const manager = {
    get: (id: string) =>
      statusOf[id]
        ? {
            id,
            status: statusOf[id],
            manifest: { id, name: id === 'hello' ? 'Hello World' : 'Off', version: '1.0.0' },
          }
        : undefined,
    listPublic: () => [],
  };
  target.mount(
    honoGroupListener(
      {
        path: '/',
        routes: extensionDoorRoutes(manager as never),
      },
      {
        before: async (c, next) => {
          if (c.req.header('x-test-via') === 'lan') markIngress(c.env.incoming, 'lan');
          if (signedInUser) c.set('user', signedInUser as never);
          await next();
        },
      }
    )
  );
});

afterEach(() => {
  setStartWorkService(undefined);
  db.$client.close();
});

describe('POST /api/extensions/:id/start-work', () => {
  it('reserves only a verified local start in the queued run transaction', async () => {
    const desk = createTestDb();
    onTestFinished(() => {
      desk.$client.close();
    });
    usePort({ computer: () => local.face, extensionStarts: () => source });
    const { source, destination, computers, place } = extensionHome(db, desk, record);
    const local = extensionComputer(desk, destination, place);
    const linked = computers.createLinked({
      name: 'Another desk',
      kind: 'added',
      made: 'linked',
      channelComputerId: 'sample-channel',
      cloudComputerId: null,
      linkedBy: null,
    });
    const post = () => request(server).post('/api/extensions/hello/start-work').send(BODY);
    for (const here of [
      undefined,
      { ...place, spaceId: linked.id },
      { ...place, computerId: linked.id },
      { ...place, computerId: place.spaceId },
    ]) {
      local.setPlace(here);
      expect((await post()).status).toBe(500);
      const id = launches.at(-1)!.sessionId;
      expect(store.get(id)).toBeNull();
      expect(record.port.list(id)).toEqual([]);
    }
    expect(db.$client.prepare('SELECT COUNT(*) FROM extension_start_intents').pluck().get()).toBe(
      0
    );
    expect(db.$client.prepare('SELECT COUNT(*) FROM turn_effects').pluck().get()).toBe(0);
    local.setPlace(place);
    const res = await post();
    expect(res.status).toBe(200);
    const sessionId = res.body.sessionId;
    const run = record.port.list(sessionId)[0]!;
    expect(source.get(run.id)).toMatchObject({
      ...place,
      sessionId,
      runId: run.id,
      attempt: 1,
      state: 'reserved',
      extensionId: 'hello',
    });
    expect(store.get(sessionId)?.extensionId).toBe('hello');
    expect(record.effects.openStartOf(run.id)).toBeDefined();
    expect(local.dispatched).toEqual([]);
    await record.worker.runOnce();
    expect(source.get(run.id)?.state).toBe('consumed');
    expect(destination.outcome(source.get(run.id)!)).toBe('consumed');
    expect(local.dispatched).toEqual([sessionId]);
  });

  it('starts one chat for a person and answers its id', async () => {
    const announced = vi.fn((start: { sessionId: string }) => {
      const [run] = record.port.list(start.sessionId);
      return {
        committed: !db.$client.inTransaction,
        status: run?.status,
        effects: run && record.effects.listForRun(run.id).map((effect) => effect.kind),
      };
    });
    onTestFinished(onSessionStartRecorded(announced));
    const res = await request(server)
      .post('/api/extensions/hello/start-work')
      .set('Origin', TRUSTED_ORIGIN)
      .send(BODY);

    expect(res.status).toBe(200);
    expect(announced).toHaveReturnedWith({
      committed: true,
      status: 'queued',
      effects: ['start_turn'],
    });
    expect(res.body).toEqual({ sessionId: expect.any(String) });
    expect(launches).toHaveLength(1);
    expect(launches[0]!.cwd).toBe('/repos/dorkos');
    expect(store.get(res.body.sessionId)).toMatchObject({
      kind: 'extension',
      extensionId: 'hello',
      reason: BODY.reason,
    });
  });

  it('records the queued run with its starter once, even after a keyed retry', async () => {
    const res = await request(server).post('/api/extensions/hello/start-work').send(BODY);
    expect(res.status).toBe(200);
    const sessionId = crypto.randomUUID();
    const starter = { ...store.get(res.body.sessionId)!, sessionId, kind: 'extension' } as const;
    const sourceRef = `start-work:${sessionId}`;
    const input = { ...launches[0]!, sessionId, sourceRef, startKey: sourceRef };
    let recorded = 0;
    const announced = vi.fn();
    onTestFinished(onSessionStartRecorded(announced));
    const enqueue = () =>
      store.enqueueExtension(
        starter,
        (save) =>
          record.port.start(input, {
            recordExtensionStarter(id, runId, attempt) {
              recorded++;
              expect(db.$client.inTransaction).toBe(true);
              expect(record.store.get(runId)).toMatchObject({
                sessionId: id,
                attempt,
                status: 'queued',
              });
              save(id);
            },
          }).runId
      );

    const runId = enqueue();
    expect(enqueue()).toBe(runId);
    expect(recorded).toBe(1);
    expect(record.port.list(sessionId)).toHaveLength(1);
    expect(announced).toHaveBeenCalledTimes(1);
  });

  it('does not announce a run when writing its starter fails', async () => {
    db.$client.exec(`
      CREATE TEMP TRIGGER refuse_starter BEFORE INSERT ON session_started_by
      BEGIN SELECT RAISE(ABORT, 'Fixture starter failure'); END
    `);
    const changed = vi.spyOn(RunAnnouncer.prototype, 'changed');
    onTestFinished(() => changed.mockRestore());
    const res = await request(server).post('/api/extensions/hello/start-work').send(BODY);
    expect(res.status).toBe(500);
    const { sessionId } = launches[0]!;
    expect(record.port.list(sessionId)).toEqual([]);
    expect(store.get(sessionId)).toBeNull();
    expect(changed).not.toHaveBeenCalled();
  });

  it.each(['insert', 'commit'])('keeps no work if the outbox %s fails', async (phase) => {
    if (phase === 'insert') {
      db.$client.exec(`
        CREATE TEMP TRIGGER refuse_start BEFORE INSERT ON turn_effects
        BEGIN SELECT RAISE(ABORT, 'Fixture outbox failure'); END
      `);
    } else {
      // Every write succeeds. Only the outermost COMMIT sees the missing parent.
      db.$client.exec(`
        CREATE TEMP TABLE parent (id INTEGER PRIMARY KEY);
        CREATE TEMP TABLE child (id REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED);
        CREATE TEMP TRIGGER refuse_commit AFTER INSERT ON turn_effects
        BEGIN INSERT INTO child VALUES (1); END
      `);
    }
    const created = vi.spyOn(record.store, 'create');
    const announced = vi.fn();
    onTestFinished(onSessionStartRecorded(announced));
    const res = await request(server).post('/api/extensions/hello/start-work').send(BODY);
    expect(res.status).toBe(500);
    expect(launches).toHaveLength(1);
    const { sessionId } = launches[0]!;
    expect(store.get(sessionId)).toBeNull();
    expect(record.port.list(sessionId)).toEqual([]);
    expect(db.$client.prepare('SELECT COUNT(*) FROM turn_effects').pluck().get()).toBe(0);
    expect(created).toHaveReturnedTimes(1);
    expect(record.port.wordsOf(created.mock.results[0]!.value)).toBeUndefined();
    expect(announced).not.toHaveBeenCalled();
  });

  it('holds a chat an extension starts to the runtime default from the network, and not from here', async () => {
    // A network sign-in is always a session cookie.
    signedInUser = { userId: 'owner', credential: 'cookie' };
    const network = await request(server)
      .post('/api/extensions/hello/start-work')
      .set('Origin', TRUSTED_ORIGIN)
      .set('x-test-via', 'lan')
      .send(BODY);
    expect(network.status).toBe(200);
    expect(launches[0]!.permissionCeiling).toBe('runtime-default');

    const here = await request(server)
      .post('/api/extensions/hello/start-work')
      .set('Origin', TRUSTED_ORIGIN)
      .send(BODY);
    expect(here.status).toBe(200);
    expect(launches[1]!.permissionCeiling).toBeUndefined();
  });

  /** Expect the owner's start by id, from here or the network, to find nothing and start nothing. */
  async function expectNothingById(via: 'local' | 'lan') {
    signedInUser = { userId: 'owner', credential: 'cookie' };
    const res = await request(server)
      .post('/api/capabilities/extensions.start_work/invoke')
      .set('Origin', TRUSTED_ORIGIN)
      .set('x-test-via', via)
      .send({ id: 'hello', ...BODY });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('unknown_capability');
    expect(launches).toHaveLength(0);
  }

  it('starts nothing by id for the owner at this computer', () => expectNothingById('local'));

  // Named in `network-reach-proofs.ts`, which counts only a plain `it`.
  it('answers start-work by id from the network as an id nobody has, and starts nothing', () =>
    expectNothingById('lan'));

  it('refuses an agent-headed request and starts nothing', async () => {
    const res = await request(server)
      .post('/api/extensions/hello/start-work')
      .set('x-dorkos-agent', 'agent-token-abc')
      .send(BODY);

    expect(res.status).toBe(403);
    expect(res.headers['content-type']).toBe('application/problem+json');
    expect(res.body.code).toBe('person_only');
    expect(res.body.detail).toMatch(/DorkOS started nothing/);
    expect(launches).toHaveLength(0);
  });

  it('refuses a request from another site and starts nothing', async () => {
    const res = await request(server)
      .post('/api/extensions/hello/start-work')
      .set('Origin', 'https://evil.example')
      .send(BODY);

    expect(res.status).toBe(403);
    expect(launches).toHaveLength(0);
  });

  it('refuses a caller without the cookie while Require login is on', async () => {
    state.authEnabled = true;
    const refused = await request(server)
      .post('/api/extensions/hello/start-work')
      .set('Origin', TRUSTED_ORIGIN)
      .send(BODY);
    expect(refused.status).toBe(403);
    expect(launches).toHaveLength(0);

    signedInUser = { userId: 'u1', credential: 'cookie' };
    const allowed = await request(server)
      .post('/api/extensions/hello/start-work')
      .set('Origin', TRUSTED_ORIGIN)
      .send(BODY);
    expect(allowed.status).toBe(200);
  });

  it('answers not_a_project with 404 for a folder in no project', async () => {
    const res = await request(server)
      .post('/api/extensions/hello/start-work')
      .send({ ...BODY, project: '/tmp/scratch' });

    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toBe('application/problem+json');
    expect(res.body).toMatchObject({
      detail: 'Choose a folder inside one of your projects.',
      code: 'not_found',
    });
    // The service's own sentence, which names the extension, stays in the log.
    expect(JSON.stringify(res.body)).not.toContain('Hello World');
    expect(launches).toHaveLength(0);
  });

  it('answers start_limit with 429 past the hourly limit', async () => {
    const now = new Date().toISOString();
    for (let i = 0; i < 10; i++) {
      store.insert({
        sessionId: `s-${i}`,
        kind: 'extension',
        extensionId: 'hello',
        startedBySessionId: null,
        originExtensionId: 'hello',
        reason: 'r',
        createdAt: now,
      });
    }
    const res = await request(server).post('/api/extensions/hello/start-work').send(BODY);

    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ code: 'rate_limited' });
    expect(launches).toHaveLength(0);
  });

  it('answers agent_paused with 409 for a paused agent, and keeps nothing for later', async () => {
    pausedFolder = DORKOS.root;
    const res = await request(server).post('/api/extensions/hello/start-work').send(BODY);

    expect(res.status).toBe(409);
    expect(res.headers['content-type']).toBe('application/problem+json');
    expect(res.body).toMatchObject({
      code: 'agent_paused',
      detail: 'The agent is paused. Resume it, then try again.',
    });
    // Refused at the door: the spy records the one attempt, but no run is saved
    // for the chat, and no start row is left to count or hand over.
    expect(launches).toHaveLength(1);
    expect(record.port.list(launches[0]!.sessionId)).toEqual([]);
    expect(store.countSince('hello', '1970-01-01T00:00:00.000Z')).toBe(0);
  });

  it('answers 400 for a body that breaks a length rule', async () => {
    const res = await request(server)
      .post('/api/extensions/hello/start-work')
      .send({ ...BODY, title: 'x'.repeat(81) });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_request');
    expect(res.body.detail).toBe('Keep the prompt, title and reason within their length limits.');
    expect(launches).toHaveLength(0);
  });

  it('answers a generic 500, never the error itself, when the server fails', async () => {
    setStartWorkService(
      new StartWorkService({
        port: () => record.port,
        store,
        projects: {
          rootWithin: async () => DORKOS.root,
          listForExtension: async () => [],
          list: async () => [DORKOS],
        },
        extensionName: () => 'Hello World',
        runningSessionIds: () => [],
        defaultRuntime: () => {
          throw new TypeError("Cannot read properties of undefined (reading 'type')");
        },
      })
    );
    const res = await request(server).post('/api/extensions/hello/start-work').send(BODY);
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({
      code: 'internal_error',
      detail: 'The chat couldn’t be started. Try again.',
    });
    expect(JSON.stringify(res.body)).not.toContain('Cannot read properties');
    expect(launches).toHaveLength(0);
  });

  it('answers not_running for an unknown extension and one that is off, never not_found', async () => {
    // `not_found` from this route means a folder outside every project, which
    // the app throws as `not_a_project`: an unknown extension must not read so.
    const unknown = await request(server).post('/api/extensions/nope/start-work').send(BODY);
    expect(unknown.status).toBe(409);
    expect(unknown.body.code).toBe('not_running');
    const off = await request(server).post('/api/extensions/off/start-work').send(BODY);
    expect(off.status).toBe(409);
    expect(off.body).toMatchObject({
      code: 'not_running',
      detail: 'Turn on Off in Settings → Extensions first.',
    });
    expect(launches).toHaveLength(0);
  });
});
