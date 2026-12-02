/** A notification keeps its chat when the native runtime assigns its canonical ID. */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  agents,
  connectorEventInbox,
  connectorEventSubscriptions,
  eq,
  sessionContext,
  sessionMessageAcceptanceReceipts,
  sessionMetadata,
} from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { ConnectorProviderInstanceIdSchema } from '@dorkos/shared/connector-schemas';
import { ConnectorEventPayloadProtector } from '@dork-labs/connector-providers';
import { RequiredSessionIdentityError } from '../../../../lib/replay/required-session-identity-error.js';
import { wireProtectedStarts } from '../../../../startup/protected-starts.js';
import { lastTurnLevelOf } from '../../../core/turn-power/turn-levels.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import {
  AGENT,
  ROOT,
  chats,
  db,
  launched,
  fromTheWeb,
  pass,
  record,
  useHandOverNow,
} from '../../../runs/__tests__/hand-over-now.fixture.js';
import { createToolState } from '../../../runtimes/claude-code/agent-types.js';
import { SessionStore } from '../../../runtimes/claude-code/sessions/session-store.js';
import { TranscriptReader } from '../../../runtimes/claude-code/sessions/transcript-reader.js';
import { mapSdkMessage } from '../../../runtimes/claude-code/sdk/sdk-event-mapper.js';
import { getMessageQueueStore } from '../../../session/message-queue-store.js';
import { PrivateSessionMessageAcceptanceService } from '../../../conversations/private-messages/acceptance.js';
import { peekProjector } from '../../../session/session-state-projector.js';
import { ConnectorEventInboxStore } from '../../event-inbox-store.js';
import { ConnectorEventDeliveryService } from '../delivery-service.js';
import { ConnectorEventGrantService } from '../grant-service.js';
import { ConnectorEventSessionSourceAdapter } from '../session-source-adapter.js';
import { CanonicalConnectorEventSessionTarget } from '../session-target.js';
import { readChatSession } from '../subscription-delivery.js';
import { fixture, now as fixtureNow, owner } from './subscription-service.fixtures.js';

useHandOverNow();
let unregister: (() => void) | undefined;
afterEach(() => {
  unregister?.();
  unregister = undefined;
  runtimeRegistry.setNotificationChatRekey();
  vi.unstubAllGlobals();
});

async function notification() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('No external provider in this fixture');
    })
  );
  const { service, policy, request, store } = fixture(db);
  mkdirSync(join(AGENT.home, '.dork'), { recursive: true });
  writeFileSync(
    join(AGENT.home, '.dork/agent.json'),
    JSON.stringify({
      id: AGENT.id,
      name: 'relay-scout',
      runtime: 'claude-code',
      registeredAt: fixtureNow,
      registeredBy: 'fixture',
    })
  );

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
  runtimeRegistry.register(runtime);
  const managed = { reconcile: async () => true, ready: () => true, stage: () => undefined };
  const grants = new ConnectorEventGrantService(store, service, policy, managed, () => fixtureNow);
  const signal = new AbortController().signal;
  const approval = await grants.approve(
    owner,
    {
      reviewId: 'notification-canonical-fixture',
      scopes: [{ ...request, agentId: AGENT.id, destination: { kind: 'agent', id: AGENT.id } }],
    },
    signal
  );
  expect(approval.state).toBe('ready');
  const subscriptionId = approval.selections[0].subscriptionId;
  const protector = new ConnectorEventPayloadProtector({
    activeKeyId: 'fixture-event-key',
    keys: new Map([['fixture-event-key', new Uint8Array(32).fill(8)]]),
  });
  const protection = { resolve: async () => protector };
  const inbox = new ConnectorEventInboxStore({ db, bootEpoch: 'notification-boot' });
  const target = new CanonicalConnectorEventSessionTarget({
    db,
    ownsAgent: (candidate, id) =>
      candidate.kind === owner.kind &&
      candidate.installationId === owner.installationId &&
      id === AGENT.id,
    sessions: runtimeRegistry,
  });
  const bind = vi.spyOn(target, 'bind');
  let now = fixtureNow;
  const adapter = new ConnectorEventSessionSourceAdapter(
    store,
    protection,
    managed,
    target,
    inbox.bootEpoch,
    () => now
  );
  runtimeRegistry.setNotificationChatRekey(adapter.rekeyKeptChat);
  const queue = getMessageQueueStore()!;
  const acceptance = new PrivateSessionMessageAcceptanceService(
    db,
    queue,
    [adapter],
    inbox.bootEpoch,
    () => new Date(now)
  );
  unregister = wireProtectedStarts({ db, acceptance, port: record.port, queue }).unregister;
  const delivery = new ConnectorEventDeliveryService({
    subscriptions: store,
    inbox,
    protection,
    managed,
    sessions: adapter,
    acceptance,
    rooms: {
      postServiceNotification: () => {
        throw new Error('Unexpected room');
      },
    },
    channels: {
      deliver: async () => {
        throw new Error('Unexpected channel');
      },
    },
    authorize: (candidate, scope) =>
      candidate.kind === owner.kind &&
      candidate.installationId === owner.installationId &&
      scope.destinationKind === 'agent' &&
      scope.destinationId === AGENT.id &&
      scope.agentId === AGENT.id,
    now: () => now,
  });

  async function turn(
    name: string,
    at: string,
    settleOutcome: 'completed' | 'failed' = 'completed'
  ) {
    now = at;
    const scope = {
      providerInstanceId: ConnectorProviderInstanceIdSchema.parse('provider-one'),
      subscriptionId,
      providerEventId: name,
      expiresAt: '2026-09-14T12:00:00.000Z',
    };
    const queued = inbox.enqueue({
      ...scope,
      subscriptionVersion: 1,
      receivedAt: at,
      normalizedPayload: protector.protect(
        { version: 1, title: name, text: 'fixture event text' },
        scope
      ),
      payloadProtection: 'encrypted',
      payloadSchemaVersion: 1,
    });
    expect(await delivery.recover(signal)).toBe(1);
    const readReceipt = () =>
      db
        .select()
        .from(sessionMessageAcceptanceReceipts)
        .where(eq(sessionMessageAcceptanceReceipts.sourceId, queued.id))
        .get();
    const accepted = readReceipt()!;
    expect(accepted).toMatchObject({ state: 'accepted', sourceKind: 'connector_event' });
    chats.push(accepted.sessionId);
    const runId = accepted.queueMessageId;
    expect(record.port.get(runId)).toMatchObject({
      status: 'queued',
      sourceRef: 'private-receipt:' + accepted.id,
    });
    await pass();
    expect(record.port.get(runId)?.status).toBe('ended');
    expect(readReceipt()).toMatchObject({
      id: accepted.id,
      sessionId: accepted.sessionId,
      queueMessageId: runId,
      state: 'settled',
      settleOutcome,
    });
    expect(
      db.select().from(connectorEventInbox).where(eq(connectorEventInbox.id, queued.id)).get()
    ).toMatchObject({
      state: 'completed',
      normalizedPayload: '',
    });
    expect(runtime.sendMessage).toHaveBeenLastCalledWith(
      accepted.sessionId,
      expect.stringContaining(name + '\n\nfixture event text'),
      expect.any(Object)
    );
    return accepted;
  }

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
  return { native, nativeBirths, script, announce, turn, bind, subscriptionId };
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
