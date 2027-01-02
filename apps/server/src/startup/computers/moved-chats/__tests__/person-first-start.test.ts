/** The home validates a person's chat source before handing the run to a simulated computer. */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import {
  agents,
  and,
  chatComputerBindings,
  eq,
  sessionBirthAllocations,
  sessionMetadata,
  turnEffects,
} from '@dorkos/db';
import { ChatBoxPersonSourceSchema, type ChatBoxPersonSource } from '@dorkos/shared/turn-chat-box';
import { runtimeRegistry } from '../../../../services/core/runtime-registry.js';
import { sessionLocationStore } from '../../../../services/core/runtime-seam/session-location-store.js';
import { writeSessionSettings } from '../../../../services/core/runtime-seam/save-session-settings.js';
import { TestHome, type TwoComputers } from '../../__tests__/two-computers-rig.js';

const NOW = '2026-12-31T09:00:00.000Z';

vi.setConfig({ testTimeout: 60_000 });

let home: TestHome;
let two: TwoComputers;
beforeAll(async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  home = await TestHome.start();
  runtimeRegistry.setDb(home.db);
}, 60_000);
beforeEach(async () => {
  two = await home.twoComputers();
});
afterEach(() => home.retire());
afterAll(() => {
  home?.stop();
  vi.useRealTimers();
});

const rowOf = (chat: string) =>
  home.db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, chat)).get();
const reserved = (chat: string) =>
  home.db
    .select()
    .from(sessionBirthAllocations)
    .where(eq(sessionBirthAllocations.sessionId, chat))
    .all().length;
const boundThere = (chat: string) =>
  home.db.select().from(chatComputerBindings).where(eq(chatComputerBindings.sessionId, chat)).all()
    .length;

/** Allocate a real person-owned chat before the remote run starts. */
function personChat(settingsFirst = false) {
  const { agentId } = two;
  const path = home.homeOf(agentId);
  const chat = randomUUID();
  const ownerId = 'fixture-owner';
  home.db
    .insert(agents)
    .values({
      id: agentId,
      name: 'Prober',
      runtime: 'claude-code',
      projectPath: path,
      registeredAt: NOW,
      updatedAt: NOW,
    })
    .run();
  const people = sessionLocationStore(home.db);
  expect(people.allocateAgentChat(() => chat, ownerId, agentId, path)).toEqual({
    kind: 'created',
    sessionId: chat,
  });
  const birth = {
    kind: 'person-agent' as const,
    sessionId: chat,
    ownerId,
    registeredAgentId: agentId,
    recordedRegisteredPath: path,
    sourceCreatedAt: NOW,
    allocationCreatedAt: people.birthAllocation(chat)!.createdAt,
  };
  if (settingsFirst)
    writeSessionSettings(home.db, chat, { model: 'kept-choice', permissionMode: 'default' }, birth);
  const draft = people.draftSource(chat);
  expect(Boolean(draft)).toBe(settingsFirst);
  const personSource = ChatBoxPersonSourceSchema.parse(draft ? { draft } : { birth });
  const send = (source: ChatBoxPersonSource | null = personSource) =>
    home.say(two.agentId, 'Tidy the workshop.', chat, {
      launcher: { kind: 'person' },
      chatBox: { window: 'fixture-window', ...(source ? { personSource: source } : {}) },
    });
  return { chat, send, people, path, draft, birth };
}

it.each([false, true])(
  'keeps the model check on a person’s first remote start (settings first %s)',
  async (settingsFirst) => {
    const { chat, send, people, path } = personChat(settingsFirst);
    const said = send();
    await home.begin(two.a, said);
    expect(rowOf(chat)).toMatchObject({
      launchOrigin: 'interactive',
      runtime: `remote:${two.a.hostId}:claude-code`,
      agentPath: path,
      modelLaunchState: 'pending-v1',
      model: settingsFirst ? 'kept-choice' : null,
      permissionMode: settingsFirst ? 'default' : null,
    });
    expect([reserved(chat), boundThere(chat), people.draftSource(chat)]).toEqual([0, 1, undefined]);
  }
);

it.each([
  'missing birth',
  'missing draft',
  'changed registration',
  'changed draft registration',
  'wrong owner',
  'wrong agent',
])(
  'does not spend a person’s reservation or draft on a stale remote start (%s)',
  async (reason) => {
    const { chat, send, people, draft, birth } = personChat(reason.includes('draft'));
    const before = rowOf(chat);
    if (reason.startsWith('changed'))
      home.db
        .update(agents)
        .set({ registeredAt: '2027-01-01T00:00:00.000Z' })
        .where(eq(agents.id, two.agentId))
        .run();
    const changed =
      reason === 'wrong owner'
        ? { ownerId: 'different-owner' }
        : reason === 'wrong agent'
          ? { registeredAgentId: ulid() }
          : undefined;
    const { runId } = send(
      changed
        ? { birth: { ...birth, ...changed } }
        : reason.startsWith('missing')
          ? null
          : undefined
    );
    await home.until(() => home.run(runId).status === 'cancelled', 60_000);
    expect(two.a.ran(runId)).toBe(false);
    expect([boundThere(chat), reserved(chat)]).toEqual([0, draft ? 0 : 1]);
    expect(people.draftSource(chat)).toEqual(draft);
    expect(rowOf(chat)).toEqual(before);
  }
);

it.each([
  ['UPDATE OF runtime ON session_metadata', 'Session birth write refused: write'],
  ['INSERT ON chat_computer_bindings', 'Could not bind the chat to its computer'],
])('retries the same draft after a missed %s', async (write, error) => {
  const { chat, send, people, draft } = personChat(true);
  home.db.$client.exec(
    `CREATE TEMP TRIGGER lost_binding BEFORE ${write} BEGIN SELECT RAISE(IGNORE); END`
  );
  const said = send();
  try {
    const effect = () =>
      home.db
        .select()
        .from(turnEffects)
        .where(and(eq(turnEffects.runId, said.runId), eq(turnEffects.kind, 'start_turn')))
        .get();
    await home.until(
      () => Boolean(effect()?.outcome) || home.run(said.runId).status === 'cancelled',
      60_000
    );
    const pending = effect();
    expect(pending?.state).toBe('pending');
    expect(JSON.parse(pending!.outcome!)).toMatchObject({ error, failures: expect.any(Number) });
    expect(home.run(said.runId).status).toBe('queued');
    expect(two.a.ran(said.runId)).toBe(false);
    expect([boundThere(chat), people.draftSource(chat)]).toEqual([0, draft]);
    expect(rowOf(chat)).toMatchObject({ runtime: null, model: 'kept-choice' });
  } finally {
    home.db.$client.exec('DROP TRIGGER lost_binding');
  }
  await home.begin(two.a, said);
  expect([boundThere(chat), people.draftSource(chat)]).toEqual([1, undefined]);
});

it.each([false, true])(
  'compares the saved folder before mapping a remote chat (wrong folder %s)',
  async (wrong) => {
    const people = sessionLocationStore(home.db);
    const chat = randomUUID();
    const location = {
      id: randomUUID(),
      ownerId: 'fixture-owner',
      cwd: home.homeOf(two.agentId),
      createdAt: NOW,
    };
    people.save(location);
    expect(people.allocateLocationChat(() => chat, location.ownerId, location)).toEqual({
      kind: 'created',
      sessionId: chat,
    });
    const birth = {
      kind: 'person-location' as const,
      sessionId: chat,
      ownerId: location.ownerId,
      locationId: location.id,
      cwd: location.cwd,
      sourceCreatedAt: NOW,
      allocationCreatedAt: people.birthAllocation(chat)!.createdAt,
    };
    const said = home.say(two.agentId, 'Tidy the workshop.', chat, {
      cwd: wrong ? '/elsewhere' : location.cwd,
      launcher: { kind: 'person' },
      chatBox: { window: 'fixture-window', personSource: { birth } },
    });
    if (wrong) {
      await home.until(() => home.run(said.runId).status === 'cancelled', 60_000);
      expect(two.a.ran(said.runId)).toBe(false);
      expect([boundThere(chat), reserved(chat), rowOf(chat)]).toEqual([0, 1, undefined]);
    } else {
      await home.begin(two.a, said);
      expect(rowOf(chat)?.modelLaunchState).toBe('pending-v1');
      expect(reserved(chat)).toBe(0);
    }
  }
);
