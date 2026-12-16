/** Cold listing reads native metadata only after verified project-scoped admission. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sessionMetadata, sessionNativeBindings, sessionBirthAllocations, eq } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { writeNativeSession } from '../../../core/runtime-seam/native-session-write.js';
import { aggregateSessionList } from '../../../session/catalog/aggregate-session-list.js';
import { createTestDb } from '@dorkos/test-utils/db';
import type { OpencodeClient } from '@opencode-ai/sdk';
import { mkdtempSync, realpathSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initBoundary } from '../../../../lib/boundary.js';
import { createOpenCodeEventContext, mapOpenCodeTurn } from '../events/event-mapper.js';
import { OpenCodeSessionRegistry } from '../sessions/session-registry.js';
import {
  publishOpenCodeSessions,
  getOpenCodeSession,
  rememberCompletedOpenCodeDirectory,
} from '../sessions/session-binding.js';
import { OpenCodeSessionMapper } from '../sessions/session-mapper.js';
import { OpenCodeSessionMap } from '../sessions/session-map.js';

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'oc-cold-list-')));
const PROJECT = join(ROOT, 'cedar');
mkdirSync(PROJECT + '/notes', { recursive: true });
beforeAll(async () => {
  vi.stubEnv('DORK_HOME', join(ROOT, 'dork'));
  await initBoundary(ROOT);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(ROOT, { recursive: true, force: true });
});
const ID = '11111111-1111-4111-8111-111111111111';
const NATIVE = 'ses_cedar';

function fixture() {
  const db = createTestDb();
  const map = new OpenCodeSessionMap(db, writeNativeSession);
  const list = vi.fn(async () => ({
    data: [
      {
        id: NATIVE,
        directory: PROJECT + '/notes',
        projectID: 'project',
        title: 'Native title',
        version: '1.19.3',
        time: { created: 1000, updated: 2000 },
      },
    ],
  }));
  const client = { session: { list } } as unknown as OpencodeClient;
  let warm = false;
  const getClient = vi.fn(async () => {
    warm = true;
    return client;
  });
  const runtime = () =>
    new OpenCodeSessionMapper(
      { peekClient: () => (warm ? client : null), getClient },
      new OpenCodeSessionMap(db)
    );
  const bind = async () => {
    map.bind(ID, NATIVE);
    db.insert(sessionMetadata)
      .values({ sessionId: ID, runtime: 'opencode', createdAt: 'earlier' })
      .run();
    await rememberCompletedOpenCodeDirectory(map, ID, NATIVE, PROJECT + '/notes', true);
  };
  return {
    db,
    map,
    list,
    client,
    getClient,
    runtime,
    bind,
    warm: () => {
      warm = true;
    },
  };
}

describe('OpenCode adapter cold listing', () => {
  it('warms a verified persisted project binding and retains the original canonical id and native metadata', async () => {
    const f = fixture();
    await f.bind();
    const sessions = await f.runtime().listSessions(PROJECT);
    expect(f.getClient).toHaveBeenCalledExactlyOnceWith(PROJECT);
    expect(sessions).toMatchObject([
      { id: ID, runtime: 'opencode', title: 'Native title', cwd: PROJECT + '/notes' },
    ]);
    expect(sessions).toHaveLength(1);
  });

  it('does not start for an unrelated folder, a sibling prefix or missing verified ownership', async () => {
    const f = fixture();
    await f.bind();
    const runtime = f.runtime();
    await expect(runtime.listSessions('/fixture/other')).resolves.toEqual([]);
    await expect(runtime.listSessions('/fixture/ced')).resolves.toEqual([]);
    await expect(runtime.listSessions(PROJECT + '-sibling')).resolves.toEqual([]);
    f.db.delete(sessionMetadata).run();
    await expect(runtime.listSessions(PROJECT)).resolves.toEqual([]);
    expect(f.getClient).not.toHaveBeenCalled();
    expect(f.list).not.toHaveBeenCalled();
  });

  it('recovers owned legacy mappings whose native folder was not yet remembered', async () => {
    const f = fixture();
    f.map.bind(ID, NATIVE);
    f.db
      .insert(sessionMetadata)
      .values({ sessionId: ID, runtime: 'opencode', createdAt: 'earlier' })
      .run();
    await expect(f.runtime().listSessions(PROJECT)).resolves.toMatchObject([
      { id: ID, title: 'Native title' },
    ]);
    expect(f.getClient).toHaveBeenCalledExactlyOnceWith(PROJECT);
  });

  it('finishes a timed-out cold list through the registry stream once, sharing the owned project read', async () => {
    const f = fixture();
    await f.bind();
    const registry = new OpenCodeSessionRegistry();
    registry.register(ID, { cwd: PROJECT + '/notes', model: 'fake/chosen' });
    const events = registry.subscribe();
    await events.next(); // Existing tracked draft snapshot, before the native read.
    const original = f.list.getMockImplementation()!;
    let ready!: () => void;
    const nativeReply = new Promise<void>((resolve) => {
      ready = resolve;
    });
    // The sidecar is ready: the delay belongs to the FIRST native project read.
    f.list.mockImplementation(async () => {
      await nativeReply;
      return original();
    });
    const published = vi.fn((rows) => publishOpenCodeSessions(registry, rows));
    const mapper = new OpenCodeSessionMapper(
      {
        peekClient: () =>
          f.getClient.mock.results.length && f.list.mock.calls.length ? f.client : null,
        getClient: f.getClient,
      },
      f.map,
      null,
      published
    );
    const runtime = new FakeAgentRuntime('opencode');
    runtime.listSessions.mockImplementation((project) => mapper.listSessions(project));
    vi.useFakeTimers();
    try {
      const first = aggregateSessionList({ runtimes: [runtime], projectDir: PROJECT });
      await vi.advanceTimersByTimeAsync(2001);
      expect(await first).toEqual({
        sessions: [],
        warnings: [{ runtime: 'opencode', message: 'listSessions timed out after 2000ms' }],
      });
      const joined = mapper.listSessions(PROJECT).then(
        (rows) => rows,
        (error: unknown) => error
      );
      await vi.advanceTimersByTimeAsync(73_362 - 2001);
      expect(published).not.toHaveBeenCalled();
      ready();
      const rows = await joined;
      expect(rows).toMatchObject([{ id: ID, title: 'Native title' }]);
      const next = events.next();
      let delivered = false;
      void next.then(() => {
        delivered = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(delivered).toBe(true);
      expect(await next).toMatchObject({
        value: {
          type: 'session_upserted',
          session: { id: ID, runtime: 'opencode', title: 'Native title', model: 'fake/chosen' },
        },
      });
      expect(f.getClient).toHaveBeenCalledTimes(1);
      expect(f.list).toHaveBeenCalledTimes(1);
      await mapper.listSessions(PROJECT);
      expect(published).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      await events.return?.();
    }
  });

  it('aborts and fences an expired cold SDK read rather than publishing a late result', async () => {
    const f = fixture();
    await f.bind();
    const original = f.list.getMockImplementation()!;
    let ready!: () => void;
    const native = new Promise<void>((resolve) => {
      ready = resolve;
    });
    f.list.mockImplementation(async () => {
      await native;
      return original();
    });
    const published = vi.fn();
    let warm = false;
    const mapper = new OpenCodeSessionMapper(
      {
        peekClient: () => (warm ? f.client : null),
        getClient: async () => {
          warm = true;
          return f.client;
        },
      },
      f.map,
      null,
      published
    );
    vi.useFakeTimers();
    try {
      const read = mapper.listSessions(PROJECT).then(
        () => null,
        (error: unknown) => error
      );
      await vi.advanceTimersByTimeAsync(120_001);
      expect(await read).toMatchObject({ message: 'OpenCode took too long to list chats.' });
      ready();
      await vi.advanceTimersByTimeAsync(0);
      expect(published).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('requires the exact ID pair and OpenCode runtime ownership, not a location alone', async () => {
    const f = fixture();
    await f.bind();
    f.db
      .update(sessionMetadata)
      .set({ runtime: 'codex' })
      .where(eq(sessionMetadata.sessionId, ID))
      .run();
    await expect(f.runtime().listSessions(PROJECT)).resolves.toEqual([]);
    f.db.update(sessionMetadata).set({ runtime: 'opencode' }).run();
    f.db.update(sessionNativeBindings).set({ runtime: 'codex' }).run();
    await expect(f.runtime().listSessions(PROJECT)).resolves.toEqual([]);
    f.db.update(sessionNativeBindings).set({ runtime: 'opencode' }).run();
    f.map.bind('22222222-2222-4222-8222-222222222222', NATIVE);
    await expect(f.runtime().listSessions(PROJECT)).resolves.toEqual([]);
    expect(f.getClient).not.toHaveBeenCalled();
  });

  it('records no folder for a mismatched native pair or owner and never creates ownership', () => {
    const f = fixture();
    f.map.bind(ID, NATIVE);
    f.map.rememberNativeDirectory(ID, NATIVE, PROJECT);
    expect(f.db.select().from(sessionNativeBindings).all()).toEqual([]);
    f.db
      .insert(sessionMetadata)
      .values({ sessionId: ID, runtime: 'opencode', createdAt: 'earlier' })
      .run();
    f.map.rememberNativeDirectory(ID, 'ses_other', PROJECT);
    expect(f.db.select().from(sessionNativeBindings).all()).toEqual([]);
    f.db.update(sessionMetadata).set({ runtime: 'codex' }).run();
    f.map.rememberNativeDirectory(ID, NATIVE, PROJECT);
    expect(f.db.select().from(sessionNativeBindings).all()).toEqual([]);
    f.db.update(sessionMetadata).set({ runtime: 'opencode' }).run();
    f.db
      .insert(sessionNativeBindings)
      .values({ sessionId: ID, runtime: 'codex', cwd: '/other', createdAt: 'earlier' })
      .run();
    f.map.rememberNativeDirectory(ID, NATIVE, PROJECT);
    expect(f.db.select().from(sessionNativeBindings).get()).toMatchObject({
      runtime: 'codex',
      cwd: '/other',
    });
  });

  it('does not consume an outstanding birth while trying to record a native receipt', () => {
    const f = fixture();
    f.map.bind(ID, NATIVE);
    f.db
      .insert(sessionMetadata)
      .values({ sessionId: ID, runtime: 'opencode', createdAt: 'earlier' })
      .run();
    f.db
      .insert(sessionBirthAllocations)
      .values({
        sessionId: ID,
        version: 1,
        createdAt: 'earlier',
        sourceKind: 'internal',
        internalSource: { kind: 'server-mint', owner: 'chat-start', mintedSessionId: ID },
      })
      .run();
    f.map.rememberNativeDirectory(ID, NATIVE, PROJECT);
    expect(f.db.select().from(sessionNativeBindings).all()).toEqual([]);
    expect(f.db.select().from(sessionBirthAllocations).all()).toHaveLength(1);
  });

  it('records only a real mapped native idle, not synthetic EOF, and refuses outside the boundary', async () => {
    const f = fixture();
    f.map.bind(ID, NATIVE);
    f.db
      .insert(sessionMetadata)
      .values({ sessionId: ID, runtime: 'opencode', createdAt: 'earlier' })
      .run();
    async function* ended() {}
    const synthetic = createOpenCodeEventContext(ID);
    for await (const event of mapOpenCodeTurn(ended(), synthetic)) {
      if (event.type === 'done')
        await rememberCompletedOpenCodeDirectory(
          f.map,
          ID,
          NATIVE,
          PROJECT,
          synthetic.nativeIdle === true
        );
    }
    expect(f.db.select().from(sessionNativeBindings).all()).toEqual([]);
    await rememberCompletedOpenCodeDirectory(f.map, ID, NATIVE, join(ROOT, '..', 'outside'), true);
    expect(f.db.select().from(sessionNativeBindings).all()).toEqual([]);
    async function* idle() {
      yield { type: 'session.idle' as const, properties: { sessionID: NATIVE } };
    }
    const native = createOpenCodeEventContext(ID);
    for await (const event of mapOpenCodeTurn(idle(), native)) {
      if (event.type === 'done')
        await rememberCompletedOpenCodeDirectory(
          f.map,
          ID,
          NATIVE,
          PROJECT,
          native.nativeIdle === true
        );
    }
    expect(f.map.mayHaveSessionsInDirectory(PROJECT)).toBe(true);
  });

  it('keeps cold known detail independent of failed list admission or full listing', async () => {
    const f = fixture();
    await f.bind();
    const store = new OpenCodeSessionMap(f.db);
    const admission = vi.spyOn(store, 'mayHaveSessionsInDirectory').mockImplementation(() => {
      throw new Error('list predicate unavailable');
    });
    f.list.mockRejectedValueOnce(new Error('full listing unavailable'));
    const get = vi.fn(async () => ({
      data: {
        id: NATIVE,
        directory: PROJECT,
        projectID: 'project',
        title: 'Targeted native',
        version: '1.19.3',
        time: { created: 1000, updated: 2000 },
      },
    }));
    const client = { session: { list: f.list, get } } as unknown as OpencodeClient;
    const mapper = new OpenCodeSessionMapper(
      { peekClient: () => null, getClient: async () => client },
      store
    );
    await expect(
      getOpenCodeSession(mapper, new OpenCodeSessionRegistry(), PROJECT, ID)
    ).resolves.toMatchObject({ id: ID, title: 'Targeted native' });
    expect(admission).not.toHaveBeenCalled();
    expect(f.list).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledExactlyOnceWith({ path: { id: NATIVE } });
  });

  it('an unavailable optional receipt cannot fail the completed turn', async () => {
    const f = fixture();
    f.map.bind(ID, NATIVE);
    f.db.$client.close();
    await expect(
      rememberCompletedOpenCodeDirectory(f.map, ID, NATIVE, PROJECT, true)
    ).resolves.toBeUndefined();
  });

  it('keeps a warm SDK authoritative without requiring tracked bindings', async () => {
    const f = fixture();
    f.warm();
    const sessions = await f.runtime().listSessions(PROJECT);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].title).toBe('Native title');
    expect(f.getClient).not.toHaveBeenCalled();
  });

  it('does not turn unavailable scope evidence into a complete empty list', async () => {
    const f = fixture();
    await f.bind();
    const runtime = f.runtime();
    f.db.$client.close();
    await expect(runtime.listSessions(PROJECT)).rejects.toThrow();
    expect(f.getClient).not.toHaveBeenCalled();
  });

  it('propagates failed admitted startup instead of claiming an empty complete list', async () => {
    const f = fixture();
    await f.bind();
    f.getClient.mockRejectedValueOnce(new Error('fixture startup unavailable'));
    await expect(f.runtime().listSessions(PROJECT)).rejects.toThrow('fixture startup unavailable');
  });
});
