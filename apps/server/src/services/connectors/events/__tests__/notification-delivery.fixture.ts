import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, vi } from 'vitest';
import { agents, connectorEventInbox, eq, sessionMessageAcceptanceReceipts } from '@dorkos/db';
import type { FakeAgentRuntime } from '@dorkos/test-utils';
import { ConnectorProviderInstanceIdSchema } from '@dorkos/shared/connector-schemas';
import { ConnectorEventPayloadProtector } from '@dork-labs/connector-providers';
import { wireProtectedStarts } from '../../../../startup/protected-starts.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import {
  AGENT,
  chats,
  db,
  pass,
  record,
  useHandOverNow,
} from '../../../runs/__tests__/hand-over-now.fixture.js';
import { getMessageQueueStore } from '../../../session/message-queue-store.js';
import { PrivateSessionMessageAcceptanceService } from '../../../conversations/private-messages/acceptance.js';
import { ConnectorEventInboxStore } from '../../event-inbox-store.js';
import { ConnectorEventDeliveryService } from '../delivery-service.js';
import { ConnectorEventGrantService } from '../grant-service.js';
import { ConnectorEventSessionSourceAdapter } from '../session-source-adapter.js';
import { CanonicalConnectorEventSessionTarget } from '../session-target.js';
import { fixture, now as fixtureNow, owner } from './subscription-service.fixtures.js';

let unregister: (() => void) | undefined;

/** Install the real run record and reset the notification wiring after each case. */
export function useNotificationDeliveryFixture(): void {
  useHandOverNow();
  afterEach(() => {
    unregister?.();
    unregister = undefined;
    runtimeRegistry.setNotificationChatRekey();
    vi.unstubAllGlobals();
  });
}

/** Mount real notification intake, consent, storage and dispatch with a scripted runtime. */
export async function mountNotification(runtime: FakeAgentRuntime) {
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
      runtime: runtime.type,
      registeredAt: fixtureNow,
      registeredBy: 'fixture',
    })
  );

  db.update(agents).set({ runtime: runtime.type }).where(eq(agents.id, AGENT.id)).run();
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

  return { turn, bind, subscriptionId };
}
