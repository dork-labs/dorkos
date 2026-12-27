import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createDb,
  relayBindingSessionMap,
  runMigrations,
  sessionBirthAllocations,
  sessionMetadata,
  type Db,
} from '@dorkos/db';
import type { RelayHeldRuntime } from '../relay-turns/port-runtime.js';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { RelayEnvelopeSchema } from '@dorkos/shared/relay-schemas';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { initBoundary } from '../../../lib/boundary.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../core/agent-identity/__tests__/agent-home-fixture.js';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import { setWorkspaceManager, type GatedWorkspaceManager } from '../../workspace/index.js';
import type { AdapterMeshCoreLike } from '../adapter-manager.js';
import type { RelayCoreLike } from '../binding-router.js';
import { BindingStore } from '../binding-store.js';
import { BindingSubsystem } from '../binding-subsystem.js';
import { chatEnvelope } from './binding-router/binding-router.fixtures.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../rooms/reseat/required-launch-store.js';

const AGENT_ID = '01JQXYZANA0000000000000000';
const OTHER_AGENT_ID = '01JQXYZANA0000000000000001';
const route = { adapterId: 'tg-bot', agentId: AGENT_ID, permissionMode: 'default' } as const;
const AT = '2026-11-22T10:00:00.000Z';
let root: string;
let home: string;
let otherHome: string;
let db: Db | undefined;
let subsystem: BindingSubsystem | undefined;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'binding-sticky-birth-')));
  home = join(root, 'river');
  otherHome = join(root, 'cedar');
  await writeAgent('opencode');
  await initBoundary(root);
  registerTestHomes([home]);
});

afterEach(async () => {
  await close();
  clearTestHomes();
  await rm(root, { recursive: true, force: true });
});

async function writeAgent(
  runtime: 'opencode' | 'claude-code',
  directory = home,
  id = AGENT_ID,
  workspace?: { mode: 'managed'; source: string }
): Promise<void> {
  await mkdir(join(directory, '.dork'), { recursive: true });
  await writeFile(
    join(directory, '.dork', 'agent.json'),
    JSON.stringify({
      id,
      name: id === AGENT_ID ? 'River' : 'Cedar',
      runtime,
      registeredAt: AT,
      registeredBy: 'fixture',
      workspace,
    })
  );
}

async function close() {
  await subsystem?.shutdown();
  subsystem = undefined;
  db?.$client.close();
  db = undefined;
}

async function open(findSession?: AgentRuntime['findSession']) {
  const database = createDb(join(root, 'relay.sqlite'));
  db = database;
  runMigrations(database);
  runtimeRegistry.setDb(database);
  const opencode = Object.assign(new FakeAgentRuntime('opencode'), { findSession });
  const claude = new FakeAgentRuntime('claude-code');
  runtimeRegistry.register(claude);
  runtimeRegistry.register(opencode);
  runtimeRegistry.setDefault('claude-code');
  const deliveries: { subject: string; payload: unknown }[] = [];
  const homes = new Map([
    [AGENT_ID, home],
    [OTHER_AGENT_ID, otherHome],
  ]);
  let handle!: Parameters<RelayCoreLike['subscribe']>[1];
  subsystem = await BindingSubsystem.init({
    db: database,
    relayCore: {
      subscribe: (_pattern, handler) => {
        handle = handler;
        return () => {};
      },
      publish: async (subject, payload) => {
        if (subject.startsWith('relay.agent.')) deliveries.push({ subject, payload });
        return { messageId: 'dispatch', deliveredTo: 1 };
      },
    },
    agentRuntimes: new Map<string, RelayHeldRuntime>([
      ['opencode', opencode],
      ['claude-code', claude],
    ]),
    meshCore: {
      getProjectPath: (id: string) => homes.get(id),
    } as AdapterMeshCoreLike,
    configPath: join(root, 'adapters.json'),
  });
  return {
    database,
    opencode,
    claude,
    deliveries,
    get subjects() {
      return deliveries.map(({ subject }) => subject);
    },
    bindings: subsystem.getBindingStore(),
    router: subsystem.getBindingRouter()!,
    send: (chatId: string, id: string) =>
      handle(
        RelayEnvelopeSchema.parse(chatEnvelope(chatId, { id, payload: { content: 'Hello' } }))
      ),
  };
}

it('binds each stateless message as its own fresh chat without saving a sticky owner', async () => {
  const run = await open();
  const binding = await run.bindings.create({ ...route, sessionStrategy: 'stateless' });
  const map = run.database.select().from(relayBindingSessionMap).get();
  await Promise.all([run.send('chat-a', 'message-a'), run.send('chat-a', 'message-b')]);

  const rows = run.database.select().from(sessionMetadata).all();
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row).toMatchObject({
      runtime: 'opencode',
      agentPath: home,
      permissionMode: null,
      launchOrigin: 'relay-binding',
      modelLaunchState: 'pending-v1',
    });
    expect(run.opencode.ensureSession).toHaveBeenCalledWith(
      row.sessionId,
      expect.objectContaining({ permissionMode: route.permissionMode })
    );
  }
  expect(run.subjects.sort()).toEqual(
    rows.map(({ sessionId }) => `relay.agent.opencode.${sessionId}`).sort()
  );
  expect(run.router.getSessionsByBinding(binding.id)).toEqual([]);
  expect(run.database.select().from(relayBindingSessionMap).get()).toEqual(map);
  expect(run.database.select().from(sessionBirthAllocations).all()).toEqual([]);
});

it('refuses a stateless chat when its agent changes during session creation', async () => {
  const run = await open();
  const binding = await run.bindings.create({ ...route, sessionStrategy: 'stateless' });
  let moved: Promise<unknown> | undefined;
  run.opencode.ensureSession.mockImplementationOnce(() => {
    moved = run.bindings.moveToAgent(binding.id, OTHER_AGENT_ID);
  });
  await run.send('chat-a', 'message-a');
  expect(moved).toBeDefined();
  await moved;
  expect(run.subjects).toEqual([]);
  expect(run.database.select().from(sessionMetadata).all()).toEqual([]);
  expect(run.router.getSessionsByBinding(binding.id)).toEqual([]);
});

it('does not retry a failed stateless first bind as a legacy session', async () => {
  const run = await open();
  await run.bindings.create({ ...route, sessionStrategy: 'stateless' });
  run.database.$client.exec(
    "CREATE TRIGGER fixture_refuse_birth AFTER INSERT ON session_metadata WHEN NEW.model_launch_state IS NOT NULL BEGIN SELECT RAISE(ABORT, 'fixture write refused'); END;"
  );
  await run.send('chat-a', 'message-a');
  expect(run.opencode.ensureSession).toHaveBeenCalledTimes(1);
  expect(run.subjects).toEqual([]);
  expect(run.database.select().from(sessionMetadata).all()).toEqual([]);
});

it('commits one sticky owner for a burst and reopens it on the chosen runtime', async () => {
  const first = await open();
  const binding = await first.bindings.create(route);
  await Promise.all([first.send('chat-a', 'message-a'), first.send('chat-a', 'message-b')]);
  const rows = first.database.select().from(sessionMetadata).all();
  expect(rows).toEqual([
    expect.objectContaining({
      runtime: 'opencode',
      agentPath: home,
      permissionMode: null,
      launchOrigin: 'relay-binding',
      modelLaunchState: 'pending-v1',
    }),
  ]);
  const id = rows[0]!.sessionId;
  const sticky = `${binding.id}:chat:chat-a`;
  expect(first.database.select().from(relayBindingSessionMap).get()?.entries).toEqual([
    [sticky, expect.objectContaining({ sessionId: id })],
  ]);
  const subject = `relay.agent.opencode.${id}`;
  expect(first.subjects).toEqual([subject, subject]);
  expect(first.opencode.ensureSession).toHaveBeenCalledTimes(1);
  expect(first.claude.ensureSession).not.toHaveBeenCalled();
  expect(first.database.select().from(sessionBirthAllocations).all()).toEqual([]);

  await close();
  await writeAgent('claude-code');
  const second = await open();
  await second.bindings.update(binding.id, { label: 'A new label' });
  await second.send('chat-a', 'message-c');
  expect(second.subjects).toEqual([subject]);
  expect(second.opencode.ensureSession).not.toHaveBeenCalled();
  expect(second.claude.ensureSession).not.toHaveBeenCalled();
  expect(second.database.select().from(sessionMetadata).all()).toEqual(rows);
});

it('imports both existing map formats once and keeps a taken chat retired after reopening', async () => {
  const store = new BindingStore(root);
  await store.init();
  const binding = await store.create(route);
  await store.shutdown();
  const legacy = [
    [`${binding.id}:chat:chat-a`, 'legacy-plain'],
    [`${binding.id}:chat:chat-b`, { sessionId: 'legacy-stamped', lastActivityAt: 12 }],
  ];
  await writeFile(join(root, 'sessions.json'), JSON.stringify(legacy));
  const first = await open();
  expect(first.router.getSessionsByBinding(binding.id)).toEqual([
    expect.objectContaining({ sessionId: 'legacy-plain', lastActivityAt: 0 }),
    expect.objectContaining({ sessionId: 'legacy-stamped', lastActivityAt: 12 }),
  ]);
  await first.send('chat-a', 'message-a');
  expect(first.subjects).toEqual(['relay.agent.claude-code.legacy-plain']);
  expect(first.opencode.ensureSession).not.toHaveBeenCalled();
  expect(first.database.select().from(sessionMetadata).all()).toEqual([]);
  expect(await first.router.takeChatSession(binding.id, 'chat-a')).toEqual({
    sessionId: 'legacy-plain',
  });
  await close();

  const second = await open();
  expect(second.router.getSessionsByBinding(binding.id)).toEqual([
    expect.objectContaining({ sessionId: 'legacy-stamped' }),
  ]);
  await second.send('chat-b', 'message-b');
  expect(second.subjects).toEqual(['relay.agent.claude-code.legacy-stamped']);
  expect(second.database.select().from(sessionBirthAllocations).all()).toEqual([]);
});

it('keeps delivery live when the map save rolls back without certifying birth', async () => {
  const first = await open();
  const binding = await first.bindings.create(route);
  first.database.$client.exec(
    "CREATE TRIGGER fixture_refuse_map BEFORE UPDATE ON relay_binding_session_map BEGIN SELECT RAISE(ABORT, 'fixture map unavailable'); END;"
  );
  await first.send('chat-a', 'message-a');
  await first.send('chat-a', 'message-b');
  const rows = first.database.select().from(sessionMetadata).all();
  expect(rows).toEqual([expect.objectContaining({ runtime: 'opencode', modelLaunchState: null })]);
  const id = rows[0]!.sessionId;
  expect(first.router.getSessionsByBinding(binding.id)).toMatchObject([{ sessionId: id }]);
  expect(first.subjects).toEqual([`relay.agent.opencode.${id}`, `relay.agent.opencode.${id}`]);
  expect(first.database.select().from(relayBindingSessionMap).get()?.entries).toEqual([]);
  expect(first.database.select().from(sessionBirthAllocations).all()).toEqual([]);
});

it('releases an older sticky generation if the route moves away and back before cleanup', async () => {
  const first = await open();
  const binding = await first.bindings.create(route);
  await first.send('chat-a', 'message-a');
  const oldId = first.router.getSessionsByBinding(binding.id)[0]!.sessionId;
  await first.bindings.moveToAgent(binding.id, 'fixture-other-agent');
  await first.bindings.moveToAgent(binding.id, AGENT_ID);
  await close();

  const second = await open();
  expect(second.router.getSessionsByBinding(binding.id)).toEqual([]);
  await second.send('chat-a', 'message-b');
  const newId = second.router.getSessionsByBinding(binding.id)[0]!.sessionId;
  expect(newId).not.toBe(oldId);
  expect(second.subjects).toEqual([`relay.agent.opencode.${newId}`]);
  expect(second.database.select().from(relayBindingSessionMap).get()?.entries).toEqual([
    [`${binding.id}:chat:chat-a`, expect.objectContaining({ sessionId: newId })],
  ]);
});

it('starts an authoritative sticky map even when the legacy file is malformed', async () => {
  await writeFile(join(root, 'sessions.json'), '{');
  const first = await open();
  const binding = await first.bindings.create(route);
  await first.send('chat-a', 'message-a');
  const record = first.router.getSessionsByBinding(binding.id)[0]!;
  await close();

  const second = await open();
  await second.send('chat-a', 'message-b');
  expect(second.subjects).toEqual([`relay.agent.opencode.${record.sessionId}`]);
  expect(second.opencode.ensureSession).not.toHaveBeenCalled();
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function pauseAtEdge() {
  const started = deferred();
  const resume = deferred();
  return {
    started: started.promise,
    resume: resume.resolve,
    async wait() {
      started.resolve();
      await resume.promise;
    },
  };
}

async function pauseManagedPlacement() {
  const checkout = join(root, 'river-workspace');
  await mkdir(checkout);
  await writeAgent('opencode', home, AGENT_ID, { mode: 'managed', source: home });
  registerTestHomes([home, otherHome], { managed: { [checkout]: home } });
  const pause = pauseAtEdge();
  setWorkspaceManager({
    ensure: async () => {
      await pause.wait();
      return { id: 'river-workspace', path: checkout };
    },
  } as unknown as GatedWorkspaceManager);
  return pause;
}

it('refuses a message placed for the old agent after the moved route has a new sticky chat', async () => {
  await writeAgent('claude-code', otherHome, OTHER_AGENT_ID);
  const pause = await pauseManagedPlacement();
  const run = await open();
  const binding = await run.bindings.create(route);
  const stale = run.send('chat-a', 'message-old');
  await pause.started;
  try {
    await run.bindings.moveToAgent(binding.id, OTHER_AGENT_ID);
    await run.router.clearSessionsForBinding(binding.id);
    await run.send('chat-a', 'message-new');
  } finally {
    pause.resume();
  }
  const verdict = await stale;
  const session = run.router.getSessionsByBinding(binding.id)[0]!;
  expect(run.deliveries).toEqual([
    {
      subject: `relay.agent.claude-code.${session.sessionId}`,
      payload: expect.objectContaining({ forAgent: otherHome }),
    },
  ]);
  expect(verdict).toMatchObject({ handled: false });
});

it('preserves a message paused during placement across a label edit', async () => {
  const pause = await pauseManagedPlacement();
  const run = await open();
  const binding = await run.bindings.create(route);
  const inbound = run.send('chat-a', 'message-one');
  await pause.started;
  try {
    await run.bindings.update(binding.id, { label: 'Renamed chat' });
  } finally {
    pause.resume();
  }
  await expect(inbound).resolves.toBeUndefined();
  expect(run.opencode.ensureSession).toHaveBeenCalledTimes(1);
  const session = run.router.getSessionsByBinding(binding.id)[0]!;
  expect(run.subjects).toEqual([`relay.agent.opencode.${session.sessionId}`]);
});

it('revalidates the route after an asynchronous runtime lookup', async () => {
  await writeAgent('claude-code', otherHome, OTHER_AGENT_ID);
  registerTestHomes([home, otherHome]);
  const store = new BindingStore(root);
  await store.init();
  const binding = await store.create(route);
  await store.shutdown();
  await writeFile(
    join(root, 'sessions.json'),
    JSON.stringify([[`${binding.id}:chat:chat-a`, 'legacy-chat']])
  );
  const pause = pauseAtEdge();
  const run = await open(async (sessionId) => {
    expect(sessionId).toBe('legacy-chat');
    await pause.wait();
    return null;
  });
  const stale = run.send('chat-a', 'message-old');
  await pause.started;
  try {
    await run.bindings.moveToAgent(binding.id, OTHER_AGENT_ID);
    await run.router.clearSessionsForBinding(binding.id);
    await run.send('chat-a', 'message-new');
  } finally {
    pause.resume();
  }
  const verdict = await stale;
  const session = run.router.getSessionsByBinding(binding.id)[0]!;
  expect(run.subjects).toEqual([`relay.agent.claude-code.${session.sessionId}`]);
  expect(verdict).toMatchObject({ handled: false });
});
