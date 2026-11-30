/** A room seat's first message and settings, and who may open one (DOR-1692). */
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { eq, sessionMessageQueue } from '@dorkos/db';
import { configManager } from '../../services/core/config-manager.js';
import {
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../services/core/agent-identity/agent-identity-service.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { OpenCodeRuntime } from '../../services/runtimes/opencode/opencode-runtime.js';
import { OpenCodeSessionMap } from '../../services/runtimes/opencode/sessions/session-map.js';
import { onDispatchLifecycle } from '../../services/session/message-dispatcher.js';
import {
  cwd,
  harness,
  makeOwnerRoomSeat,
  reply,
  root,
  row,
  runtime,
  send,
} from './sessions-person-birth.fixture.js';

afterEach(() => {
  runtimeRegistry.register(runtime);
  configManager.set('auth', { enabled: true });
  resetAgentIdentityService();
});

it.each(['legacy', 'minted'] as const)(
  'accepts the owner’s first message to a %s room seat',
  async (seatKind) => {
    const { sessionId, birth, pendingBirth } = makeOwnerRoomSeat(seatKind, seatKind);
    const settled = vi.fn();
    const stop = onDispatchLifecycle((event) => {
      if (event.phase === 'settled') settled(event);
    });
    try {
      const result = await send(sessionId);
      expect(result.status).toBe(202);
      expect(result.body.sessionId).toBe(sessionId);
      expect(row(sessionId)).toMatchObject({
        runtime: 'opencode',
        agentPath: birth ? cwd : null,
        launchOrigin: 'interactive',
        modelLaunchState: birth ? 'pending-v1' : null,
      });
      expect(pendingBirth()).toBeUndefined();
      await vi.waitFor(() =>
        expect(settled).toHaveBeenCalledWith(expect.objectContaining({ sessionId }))
      );
      expect(runtime.sendMessage.mock.calls.filter(([id]) => id === sessionId)).toEqual([
        [sessionId, 'Owned first-send fixture', expect.objectContaining({ cwd, forAgent: cwd })],
      ]);
    } finally {
      stop();
    }
  }
);

/** OpenCode with real prepared settings, registered in place of the fake until the case ends. */
function settingsRuntime() {
  const getClient = vi.fn(async () => {
    throw new Error('Unexpected OpenCode sidecar access');
  });
  const openCode = new OpenCodeRuntime({
    provider: { getClient, peekClient: () => null },
    sessionMap: new OpenCodeSessionMap(harness.db()),
    runsOnCredits: () => false,
  });
  openCode.setSessionSettings(runtimeRegistry);
  runtimeRegistry.register(openCode);
  return { openCode, getClient };
}

it.each(['legacy', 'minted'] as const)(
  'keeps settings saved before the owner’s first message to a %s room seat',
  async (seatKind) => {
    const { sessionId, birth, pendingBirth } = makeOwnerRoomSeat(seatKind, `settings-${seatKind}`);
    const initialBirth = pendingBirth();
    const { openCode, getClient } = settingsRuntime();
    const sendNative = vi
      .spyOn(openCode, 'sendMessage')
      .mockImplementation(async function* (_id, _content, opts) {
        opts?.dispatchHold?.proceed();
        yield* reply();
      });
    const settled = vi.fn();
    const stop = onDispatchLifecycle((event) => {
      if (event.phase === 'settled') settled(event);
    });
    const patch = (settings: { fastMode: true } | { permissionMode: 'default' }) =>
      harness.call('patch', `/api/sessions/${sessionId}`).query({ cwd }).send(settings);
    try {
      const first = await patch({ fastMode: true });
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({ id: sessionId, runtimeUnbound: true });
      expect(row(sessionId)).toMatchObject({
        runtime: null,
        modelLaunchState: birth ? 'pending-v1' : null,
        fastMode: true,
      });
      expect(pendingBirth()).toEqual(initialBirth);

      const repeated = await patch({ permissionMode: 'default' });
      expect(repeated.status).toBe(200);
      expect(row(sessionId)).toMatchObject({
        runtime: null,
        permissionMode: 'default',
        permissionModeByPerson: true,
        fastMode: true,
      });
      expect(pendingBirth()).toEqual(initialBirth);

      const result = await send(sessionId);
      expect(result.status).toBe(202);
      expect(result.body.sessionId).toBe(sessionId);
      expect(row(sessionId)).toMatchObject({
        runtime: 'opencode',
        launchOrigin: 'interactive',
        modelLaunchState: birth ? 'pending-v1' : null,
        permissionMode: 'default',
        permissionModeByPerson: true,
        fastMode: true,
      });
      expect(pendingBirth()).toBeUndefined();
      await vi.waitFor(() =>
        expect(settled).toHaveBeenCalledWith(expect.objectContaining({ sessionId }))
      );
      expect(sendNative).toHaveBeenCalledTimes(1);
      expect(getClient).not.toHaveBeenCalled();
    } finally {
      stop();
      runtimeRegistry.register(runtime);
    }
  }
);

/** A first message to a chat, before the caller under test is set on it. */
const firstMessage = (id: string) => harness.call('post', `/api/sessions/${id}/messages`);

async function realKey(): Promise<string> {
  const held = await harness.call('post', '/api/auth/api-key/create').send({ name: 'Seat test' });
  const made =
    held.status === 428 ? (await harness.confirm(held.body.heldActionId)).body.result : held.body;
  return made.key;
}

it.each([
  [
    'an agent',
    async () => ({
      'x-dorkos-agent': await initAgentIdentityService(harness.db()).mint({
        agentPath: cwd,
        displayName: 'Ana',
      }),
    }),
  ],
  ['an unverified token', async () => ({ 'x-dorkos-agent': 'made-up-agent-token' })],
  ['a key', async () => ({ Authorization: `Bearer ${await realKey()}`, Cookie: '' })],
  ['a cross-site call', async () => ({ 'sec-fetch-site': 'cross-site' })],
  [
    'no session once an owner exists',
    async () => {
      configManager.set('auth', { enabled: false });
      return { Cookie: '' };
    },
  ],
] as const)(
  '%s gets the missing chat on a pending seat from both routes, and nothing is written',
  async (_name, as) => {
    const { sessionId, pendingBirth } = makeOwnerRoomSeat('minted', `refused-${randomUUID()}`);
    const before = pendingBirth();
    const headers: Record<string, string> = await as();
    const answer = await firstMessage(sessionId).set(headers).send({
      content: 'Owned first-send fixture',
      create: true,
    });
    // The settings route, too, where a person's change would succeed: it has no launcher check.
    settingsRuntime();
    const settings = await harness
      .call('patch', `/api/sessions/${sessionId}`)
      .set(headers)
      .send({ fastMode: true });
    for (const refused of [answer, settings]) {
      expect(refused.status).toBe(404);
      expect(refused.body.code).toBe('session_not_found');
    }
    expect(row(sessionId)).toBeUndefined();
    expect(pendingBirth()).toEqual(before);
    const queued = harness
      .db()
      .select()
      .from(sessionMessageQueue)
      .where(eq(sessionMessageQueue.sessionId, sessionId))
      .all();
    expect(queued).toEqual([]);
    expect(runtime.sendMessage.mock.calls.some(([id]) => id === sessionId)).toBe(false);
  }
);

it('keeps the seat where its room put it, whatever folder or agent the body names', async () => {
  const { sessionId } = makeOwnerRoomSeat('minted', 'moved');
  const elsewhere = join(root!, 'elsewhere');
  await mkdir(elsewhere, { recursive: true });
  runtime.withScenarios([reply]);
  const settled = vi.fn();
  const stop = onDispatchLifecycle((event) => {
    if (event.phase === 'settled') settled(event);
  });
  try {
    const answer = await firstMessage(sessionId).send({
      content: 'Owned first-send fixture',
      create: true,
      cwd: elsewhere,
      agentPath: elsewhere,
      runtime: 'opencode',
    });
    expect(answer.status).toBe(202);
    expect(row(sessionId)).toMatchObject({ agentPath: cwd, launchOrigin: 'interactive' });
    await vi.waitFor(() =>
      expect(settled).toHaveBeenCalledWith(expect.objectContaining({ sessionId }))
    );
    expect(runtime.sendMessage).toHaveBeenCalledWith(
      sessionId,
      'Owned first-send fixture',
      expect.objectContaining({ cwd, forAgent: cwd })
    );
  } finally {
    stop();
  }
});

it("an outside author's first turn on the owner's seat seeds no level and is born a room turn", async () => {
  const { sessionId, roomId, agentId, pendingBirth } = makeOwnerRoomSeat('minted', 'outside');
  const birth = pendingBirth()!;
  await runtimeRegistry.persistSessionRuntime(
    sessionId,
    'opencode',
    { kind: 'room', externalAuthor: true },
    cwd,
    { kind: 'room-seat', roomId, authorId: agentId, agentPath: cwd, ...birth }
  );
  expect(row(sessionId)).toMatchObject({
    runtime: 'opencode',
    launchOrigin: 'room',
    modelLaunchState: 'pending-v1',
    permissionMode: null,
    permissionModeByPerson: null,
  });
  expect(pendingBirth()).toBeUndefined();
});
