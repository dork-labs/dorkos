/** A notification keeps its chat when the native runtime assigns its canonical ID. */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  agents,
  connectorEventSubscriptions,
  eq,
  sessionContext,
  sessionMetadata,
} from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { RequiredSessionIdentityError } from '../../../../lib/replay/required-session-identity-error.js';
import { lastTurnLevelOf } from '../../../core/turn-power/turn-levels.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import {
  AGENT,
  ROOT,
  chats,
  db,
  launched,
  fromTheWeb,
  record,
} from '../../../runs/__tests__/hand-over-now.fixture.js';
import { createToolState } from '../../../runtimes/claude-code/agent-types.js';
import { SessionStore } from '../../../runtimes/claude-code/sessions/session-store.js';
import { TranscriptReader } from '../../../runtimes/claude-code/sessions/transcript-reader.js';
import { mapSdkMessage } from '../../../runtimes/claude-code/sdk/sdk-event-mapper.js';
import { peekProjector } from '../../../session/session-state-projector.js';
import { readChatSession } from '../subscription-delivery.js';
import { now as fixtureNow } from './subscription-service.fixtures.js';

import {
  mountNotification,
  useNotificationDeliveryFixture,
} from './notification-delivery.fixture.js';

useNotificationDeliveryFixture();

async function notification() {
  const runtime = new FakeAgentRuntime('claude-code');
  const capabilities = runtime.getCapabilities();
  capabilities.permissionModes.default = 'default';
  runtime.getCapabilities.mockReturnValue(capabilities);
  const native = new SessionStore();
  const nativeBirths: string[] = [];
  native.configureSettings(runtimeRegistry, 'default');
  const transcriptReader = new TranscriptReader();
  vi.spyOn(transcriptReader, 'hasTranscript').mockResolvedValue({ exists: false });
  runtime.getInternalSessionId.mockImplementation((id) => native.getInternalSessionId(id));
  const delivery = await mountNotification(runtime);

  async function announce(from: string, to: string) {
    const producer = native.findSession(from)!;
    expect(producer).toBeDefined();
    for await (const _ of mapSdkMessage(
      {
        type: 'system',
        subtype: 'init',
        session_id: to,
        apiKeySource: 'none',
        claude_code_version: '0.0.0',
        cwd: AGENT.home,
        tools: [],
        mcp_servers: [],
        model: 'fixture-model',
        permissionMode: 'default',
        slash_commands: [],
        output_style: 'normal',
        skills: [],
        plugins: [],
        uuid: randomUUID(),
      },
      producer,
      from,
      createToolState()
    )) {
      // The production mapper records the native ID before the message sender persists it.
    }
    await native.rebindSdkSession(from, to, from, producer);
  }

  async function openNativeTurn() {
    const [id, , opts] = runtime.sendMessage.mock.lastCall!;
    const existing = native.findSession(id);
    const opened = await native.ensureForMessage(id, transcriptReader, AGENT.home, opts);
    if (opened !== existing) nativeBirths.push(id);
    return id;
  }

  function script(firstCanonical?: string, beforeInit?: (from: string) => void | Promise<void>) {
    const again = async function* () {
      const from = await openNativeTurn();
      yield { type: 'text_delta' as const, data: { text: 'fixture received again' } };
      yield { type: 'done' as const, data: { sessionId: from } };
    };
    runtime.withScenarios([
      async function* () {
        const from = await openNativeTurn();
        expect(native.getInternalSessionId(from)).toBe(from);
        await beforeInit?.(from);
        await announce(from, firstCanonical ?? from);
        yield { type: 'text_delta' as const, data: { text: 'fixture received' } };
        yield { type: 'done' as const, data: { sessionId: from } };
      },
      again,
      again,
    ]);
  }
  return { native, nativeBirths, script, announce, ...delivery };
}

const metadata = (sessionId: string) =>
  db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, sessionId)).get();

const next = '2026-09-07T12:05:00.000Z';

it('reuses the first protected notification chat when the native ID stays the same', async () => {
  const f = await notification();
  f.script();
  const first = await f.turn('first', fixtureNow);
  const second = await f.turn('second', next);
  expect(second.sessionId).toBe(first.sessionId);
  expect(f.bind).toHaveBeenCalledTimes(1);
  expect(f.nativeBirths).toEqual([first.sessionId]);
});

it('follows a proved native rekey without changing the accepted receipt', async () => {
  const f = await notification();
  const canonical = randomUUID();
  chats.push(canonical);
  const reading = { contextTokens: 41, contextMaxTokens: 200_000, observedAt: fixtureNow };
  f.script(canonical, (from) => {
    db.insert(sessionContext)
      .values({ sessionId: from, ...reading })
      .run();
  });
  const first = await f.turn('first', fixtureNow);
  expect(first.sessionId).not.toBe(canonical);
  expect(f.native.getInternalSessionId(first.sessionId)).toBe(canonical);
  expect(peekProjector(canonical)?.sessionId).toBe(canonical);
  expect(peekProjector(first.sessionId)).toBe(peekProjector(canonical));
  expect(metadata(first.sessionId)).toBeUndefined();
  expect(metadata(canonical)).toMatchObject({
    permissionMode: null,
    runtime: 'claude-code',
    agentPath: AGENT.home,
  });
  expect(readChatSession(db, f.subscriptionId)).toBe(canonical);
  expect(db.select().from(sessionContext).all()).toEqual([{ sessionId: canonical, ...reading }]);
  const second = await f.turn('second', next);
  expect(second.sessionId).toBe(canonical);
  expect(metadata(second.sessionId)?.permissionMode).toBeNull();
  expect(f.bind).toHaveBeenCalledTimes(1);
  expect(f.nativeBirths).toEqual([first.sessionId]);
  expect(readChatSession(db, f.subscriptionId)).toBe(canonical);
});

it.each(['bypassPermissions', 'plan'] as const)(
  'keeps the chat saved at %s and limits only the notification turn',
  async (mode) => {
    const f = await notification();
    f.script();
    const { sessionId } = await f.turn('first', fixtureNow);
    await runtimeRegistry.saveSessionSettings(sessionId, { permissionMode: mode });
    const second = await f.turn('second', next);
    expect(second.sessionId).toBe(sessionId);
    expect(launched.at(-1)?.runId).toBe(second.queueMessageId);
    expect(lastTurnLevelOf(sessionId)).toMatchObject({
      outsider: true,
      reach: mode === 'plan' ? 'read' : 'edit',
    });
    expect(metadata(sessionId)?.permissionMode).toBe(mode);
    const owner = await record.handOver({
      ...fromTheWeb(sessionId, 'My next turn'),
      origin: { kind: 'session-relay' },
    });
    expect(owner.kind).toBe('handed');
    await expect.poll(() => record.store.get(owner.runId)?.ending).toBe('completed');
    expect(lastTurnLevelOf(sessionId)?.reach).toBe(mode === 'plan' ? 'read' : 'everything');
    expect(f.nativeBirths).toEqual([sessionId]);
  }
);

it('keeps the subscription and both metadata rows when rekey refuses a different owner', async () => {
  const f = await notification();
  f.script();
  const first = await f.turn('first', fixtureNow);
  const other = randomUUID();
  const otherHome = join(ROOT, 'unrelated-qa-agent');
  await runtimeRegistry.persistSessionRuntime(
    other,
    'claude-code',
    { kind: 'connector-event' },
    otherHome
  );
  f.native.ensureSession(other, { cwd: otherHome, permissionMode: 'default', hasStarted: true });
  const sourceBefore = metadata(first.sessionId);
  const otherBefore = metadata(other);
  expect(sourceBefore?.agentPath).toBe(AGENT.home);
  expect(otherBefore?.agentPath).toBe(otherHome);

  await expect(f.announce(first.sessionId, other)).rejects.toBeInstanceOf(
    RequiredSessionIdentityError
  );
  expect(f.native.getInternalSessionId(first.sessionId)).toBe(first.sessionId);
  expect(metadata(first.sessionId)).toEqual(sourceBefore);
  expect(metadata(other)).toEqual(otherBefore);
  expect(readChatSession(db, f.subscriptionId)).toBe(first.sessionId);
  expect(f.bind).toHaveBeenCalledTimes(1);
  expect(f.nativeBirths).toEqual([first.sessionId]);
});

it('does not replace a notification chat chosen after dispatch', async () => {
  const f = await notification();
  const canonical = randomUUID();
  const replacement = randomUUID();
  chats.push(canonical, replacement);
  await runtimeRegistry.persistSessionRuntime(
    replacement,
    'claude-code',
    { kind: 'connector-event' },
    AGENT.home
  );
  f.script(canonical, (from) => {
    expect(readChatSession(db, f.subscriptionId)).toBe(from);
    db.update(connectorEventSubscriptions)
      .set({ sessionId: replacement })
      .where(eq(connectorEventSubscriptions.id, f.subscriptionId))
      .run();
  });

  const first = await f.turn('first', fixtureNow);
  expect(f.native.getInternalSessionId(first.sessionId)).toBe(canonical);
  expect(readChatSession(db, f.subscriptionId)).toBe(replacement);
  expect((await f.turn('second', next)).sessionId).toBe(replacement);
  expect(f.bind).toHaveBeenCalledTimes(1);
});

it('does not carry the saved destination across a registration change during dispatch', async () => {
  const f = await notification();
  const canonical = randomUUID();
  chats.push(canonical);
  f.script(canonical, (from) => {
    expect(readChatSession(db, f.subscriptionId)).toBe(from);
    db.update(agents)
      .set({ updatedAt: '2026-09-07T12:01:00.000Z' })
      .where(eq(agents.id, AGENT.id))
      .run();
  });

  const first = await f.turn('first', fixtureNow);
  expect(f.native.getInternalSessionId(first.sessionId)).toBe(canonical);
  expect(metadata(canonical)?.agentPath).toBe(AGENT.home);
  expect(readChatSession(db, f.subscriptionId)).toBe(first.sessionId);
  const second = await f.turn('second', next);
  expect(second.sessionId).not.toBe(canonical);
  expect(second.sessionId).not.toBe(first.sessionId);
  expect(f.bind).toHaveBeenCalledTimes(2);
});

it('keeps both chats and their context when the notification rename is refused', async () => {
  const f = await notification();
  const other = randomUUID();
  chats.push(other);
  await runtimeRegistry.persistSessionRuntime(
    other,
    'claude-code',
    { kind: 'interactive' },
    AGENT.home
  );
  const before = metadata(other);
  expect(before?.agentPath).toBe(AGENT.home);
  const otherContext = {
    sessionId: other,
    contextTokens: 9,
    contextMaxTokens: 200_000,
    observedAt: '2026-09-07T11:59:00.000Z',
  };
  const sourceContext = { contextTokens: 41, contextMaxTokens: 200_000, observedAt: fixtureNow };
  db.insert(sessionContext).values(otherContext).run();
  f.script(other, (from) => {
    db.insert(sessionContext)
      .values({ sessionId: from, ...sourceContext })
      .run();
  });

  const first = await f.turn('first', fixtureNow, 'failed');
  expect(f.native.getInternalSessionId(first.sessionId)).toBe(first.sessionId);
  expect(metadata(first.sessionId)).toMatchObject({
    agentPath: AGENT.home,
    launchOrigin: 'connector-event',
  });
  expect(metadata(other)).toEqual(before);
  expect(db.select().from(sessionContext).all()).toEqual(
    expect.arrayContaining([otherContext, { sessionId: first.sessionId, ...sourceContext }])
  );
  expect(readChatSession(db, f.subscriptionId)).toBe(first.sessionId);
  expect(f.bind).toHaveBeenCalledTimes(1);
});

it('does not move a saved notification chat without the native producer', async () => {
  const f = await notification();
  const canonical = randomUUID();
  chats.push(canonical);
  f.script(canonical, async (from) => {
    expect(readChatSession(db, f.subscriptionId)).toBe(from);
    await runtimeRegistry.rekeySessionSettings(from, canonical);
    expect(metadata(canonical)?.launchOrigin).toBe('connector-event');
    expect(readChatSession(db, f.subscriptionId)).toBe(from);
  });

  const first = await f.turn('first', fixtureNow);
  expect(readChatSession(db, f.subscriptionId)).toBe(first.sessionId);
  expect(metadata(first.sessionId)).toBeUndefined();
  expect(f.bind).toHaveBeenCalledTimes(1);
});

it('rolls back the saved notification destination if its metadata move fails', async () => {
  const f = await notification();
  const canonical = randomUUID();
  chats.push(canonical);
  f.script(canonical, () => {
    db.$client.function('fixture_canonical_id', () => canonical);
    db.$client.exec(`CREATE TEMP TRIGGER reject_fixture_rename BEFORE INSERT ON session_metadata
      WHEN NEW.session_id = fixture_canonical_id()
      BEGIN SELECT RAISE(ABORT, 'fixture metadata insertion failed'); END`);
  });

  const first = await f.turn('first', fixtureNow);
  expect(metadata(first.sessionId)).toMatchObject({
    agentPath: AGENT.home,
    launchOrigin: 'connector-event',
  });
  expect(metadata(canonical)).toBeUndefined();
  expect(readChatSession(db, f.subscriptionId)).toBe(first.sessionId);
  expect(f.bind).toHaveBeenCalledTimes(1);
});
