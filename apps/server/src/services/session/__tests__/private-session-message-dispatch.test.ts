import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  and,
  connectionOperationGrants,
  connectorAgentRequests,
  connectorOperationRevisions,
  connectorProviderInstances,
  connectorReviewRequests,
  connections,
  eq,
  sessionMessageAcceptanceReceipts,
  type Db,
} from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  adoptAcceptedPrivateMessages,
  adoptQueuedMessages,
  resetMessageDispatcher,
} from '../message-dispatcher.js';
import { MessageQueueStore, setMessageQueueStore } from '../message-queue-store.js';
import {
  PrivateSessionMessageAcceptanceService,
  setPrivateSessionMessageAcceptanceService,
  type PrivateSessionMessageSourceAdapter,
  type PrivateSessionMessageSourceRef,
} from '../private-messages/acceptance.js';
import { disposeProjector, getOrCreateProjector } from '../session-state-projector.js';
import { ConnectorAgentRequestSourceAdapter } from '../../connectors/agent-request-service.js';
import type { ConnectorEventGrantPort } from '../../connectors/events/grant-port.js';
import { RuntimeRegistry } from '../../core/runtime-registry.js';

const NOW = new Date('2026-09-07T12:00:00.000Z');
const SESSION_ID = '00000000-0000-4000-8000-000000000740';
type AgentRequestRef = Extract<PrivateSessionMessageSourceRef, { kind: 'connector_agent_request' }>;

function seedRequest(db: Db, suffix: string, originRuntime = 'claude-code'): AgentRequestRef {
  const requestId = `request-${suffix}`;
  db.insert(connectorReviewRequests)
    .values({
      id: `review-${suffix}`,
      actionKind: 'agent_connection_request',
      actionVersion: 1,
      requesterKind: 'agent',
      requesterId: 'agent-1',
      agentId: 'agent-1',
      sessionId: SESSION_ID,
      authorityBindingDigest: 'sha256:authority',
      targetKind: 'service',
      targetId: 'gmail',
      actionPayloadJson: '{}',
      state: 'approved',
      expiresAt: '2026-09-08T00:00:00.000Z',
      idempotencyKey: requestId,
      createdAt: NOW.toISOString(),
    })
    .run();
  db.insert(connectorAgentRequests)
    .values({
      id: requestId,
      reviewRequestId: `review-${suffix}`,
      agentId: 'agent-1',
      sessionId: SESSION_ID,
      serviceSlug: 'gmail',
      requestedAccess: 'read',
      requestedEventsJson: '[]',
      reason: 'Read new mail',
      resumeState: 'ready',
      resumeToken: `token-${suffix}`,
      sourceGeneration: `generation-${suffix}`,
      originRuntime,
      originAgentPath: '/agents/researcher',
      originAuthorityDigest: 'sha256:authority',
      outcome: 'granted',
      resolvedConnectionId: 'connection-1',
      resolvedOperationRevisionIdsJson: '["revision-1"]',
      resolvedEventsJson: '[]',
      resolvedAt: NOW.toISOString(),
      createdAt: NOW.toISOString(),
    })
    .run();
  return {
    kind: 'connector_agent_request',
    requestId,
    sourceGeneration: `generation-${suffix}`,
    resumeToken: `token-${suffix}`,
  };
}

function adapter(
  originRuntime = 'claude-code'
): PrivateSessionMessageSourceAdapter<AgentRequestRef> {
  return {
    kind: 'connector_agent_request',
    consume(tx, ref) {
      const changed = tx
        .update(connectorAgentRequests)
        .set({ resumeState: 'resumed' })
        .where(
          and(
            eq(connectorAgentRequests.id, ref.requestId),
            eq(connectorAgentRequests.resumeState, 'ready'),
            eq(connectorAgentRequests.sourceGeneration, ref.sourceGeneration),
            eq(connectorAgentRequests.resumeToken, ref.resumeToken)
          )
        )
        .run().changes;
      if (changed !== 1) throw new Error('stale source claim');
      return {
        sourceKind: ref.kind,
        sourceId: ref.requestId,
        sourceGeneration: ref.sourceGeneration,
        sessionId: SESSION_ID,
        agentId: 'agent-1',
        originRuntime,
        originAgentPath: '/agents/researcher',
        originAuthorityDigest: 'sha256:authority',
        queuePlaceholder: '[Private connection update]',
      };
    },
    async prepare(receipt) {
      return {
        sourceKind: 'connector_agent_request',
        sourceId: receipt.sourceId,
        sourceGeneration: receipt.sourceGeneration,
        content: 'Access to Gmail is ready.',
      };
    },
    revalidate(tx, receipt) {
      const source = tx
        .select()
        .from(connectorAgentRequests)
        .where(eq(connectorAgentRequests.id, receipt.sourceId))
        .get();
      if (!source || source.resumeState !== 'resumed') throw new Error('source changed');
    },
  };
}

async function settle(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 20));
}

describe('private receipt adoption', () => {
  // A connection's event and a decided request start through the turn port since T11b
  // (`runs/__tests__/protected-starts-through-port.test.ts`); a receipt's queue row, from an
  // earlier version or a page's events, is still kept out of generic recovery.
  let db: Db;
  let queue: MessageQueueStore;
  let runtime: FakeAgentRuntime;
  let service: PrivateSessionMessageAcceptanceService;

  beforeEach(() => {
    db = createTestDb();
    queue = new MessageQueueStore(db);
    runtime = new FakeAgentRuntime();
    runtime.getInternalSessionId.mockReturnValue(undefined);
    service = new PrivateSessionMessageAcceptanceService(
      db,
      queue,
      [adapter()],
      'boot-a',
      () => NOW
    );
    setMessageQueueStore(queue);
    setPrivateSessionMessageAcceptanceService(service);
  });

  afterEach(async () => {
    await settle();
    resetMessageDispatcher();
    setPrivateSessionMessageAcceptanceService(undefined);
    setMessageQueueStore(undefined);
    disposeProjector(SESSION_ID);
  });

  it.each([
    'accepted',
    'dispatching',
    'turn_started',
    'settled',
    'cancelled',
    'outcome_unknown',
  ] as const)('keeps a receipt-linked %s row out of generic queue recovery', (state) => {
    const ref = seedRequest(db, state);
    const accepted = service.accept(ref);
    db.update(sessionMessageAcceptanceReceipts)
      .set({ state })
      .where(eq(sessionMessageAcceptanceReceipts.id, accepted.receipt.id))
      .run();

    expect(
      adoptQueuedMessages({
        sessionId: SESSION_ID,
        projector: getOrCreateProjector(SESSION_ID),
        runtime,
      })
    ).toBe(0);
    expect(runtime.sendMessage).not.toHaveBeenCalled();
    expect(queue.list(SESSION_ID)).toHaveLength(1);
  });
});
