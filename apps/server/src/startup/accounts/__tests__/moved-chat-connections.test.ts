/**
 * A chat that moves to a new chat keeps its own connected-app choices: an app turned off for it, and
 * the actions picked for it alone. Asked as the new chat's own turn asks, through the production moves.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  and,
  connectionOperationGrants,
  connections,
  connectorOperationRevisions,
  eq,
  sessionConnectionOverrides,
} from '@dorkos/db';
import { FakeConnectorProvider } from '@dorkos/test-utils';
import {
  ConnectorProviderInstanceIdSchema,
  type ConnectionId,
} from '@dorkos/shared/connector-schemas';
import { SessionConnectorAttachmentStore } from '../../../services/connectors/attachment-store.js';
import { ConnectorAccessQueryService } from '../../../services/connectors/execution/access-query-service.js';
import { createServerPrincipal } from '../../../services/connectors/principal/server-principal.js';
import { ConnectorRegistry } from '../../../services/connectors/registry.js';
import { carryConnectionChoices } from '../../../services/rooms/reseat/carried-connections.js';
import { continueOnRuntime } from '../../../services/session/fleet/continue-on-runtime.js';
import { claude, db, discardLimitMove, home, MOVES, OLD } from './moved-chats.fixture.js';

const OWNER = { kind: 'local_install', installationId: 'install-a' } as const;
const AGENT = 'agent-ana';
const MAIL = 'connection-mail' as ConnectionId;
const AT = '2026-12-01T09:00:00.000Z';
const ALL_MOVES: Record<string, () => Promise<string>> = {
  ...MOVES,
  'a chat continued on another runtime': async () =>
    (await continueOnRuntime(OLD, 'codex', 'user-ana')).sessionId,
};

let access: ConnectorAccessQueryService;
let switches: SessionConnectorAttachmentStore;

function grant(subjectType: 'agent' | 'session', action: string, revokedAt: string | null = null) {
  const subjectId = subjectType === 'agent' ? AGENT : OLD;
  db.insert(connectionOperationGrants)
    .values({
      id: `${subjectId}-${action}`,
      subjectType,
      subjectId,
      agentId: AGENT,
      connectionId: MAIL,
      operationRevisionId: action,
      createdBy: 'operator',
      createdAt: AT,
      revokedAt,
    })
    .run();
}

/** The mail actions a chat's own turn can use. */
async function actionsIn(chat: string): Promise<string[]> {
  const turn = createServerPrincipal({
    kind: 'runtime',
    owner: OWNER,
    bindingId: `binding-${chat}`,
    runtime: 'claude-code',
    canonicalSessionId: chat,
    agentId: AGENT,
    agentPath: home,
    canonicalCwd: home,
  });
  const { connections: usable } = await access.listRuntimeConnections(turn);
  if (usable.length === 0) return [];
  const { operations } = await access.listRuntimeOperations(turn, MAIL);
  return operations.map((operation) => operation.operationSlug);
}

/** Every record of its own a chat holds about connected apps. */
const recordsOf = (chat: string) => [
  ...db
    .select()
    .from(sessionConnectionOverrides)
    .where(eq(sessionConnectionOverrides.sessionId, chat))
    .all(),
  ...db
    .select()
    .from(connectionOperationGrants)
    .where(
      and(
        eq(connectionOperationGrants.subjectType, 'session'),
        eq(connectionOperationGrants.subjectId, chat)
      )
    )
    .all(),
];

beforeEach(() => {
  const registry = new ConnectorRegistry({
    db,
    configuredOwner: { ownerKind: 'local_install', ownerId: OWNER.installationId },
  });
  const instanceId = ConnectorProviderInstanceIdSchema.parse('provider-a');
  registry.register(
    new FakeConnectorProvider({ type: 'fake', instanceId, custody: 'self-host' }),
    'material-a'
  );
  db.insert(connections)
    .values({
      id: MAIL,
      providerInstanceId: instanceId,
      externalAccountRef: 'account-a',
      toolkit: 'gmail',
      label: 'Work mail',
      status: 'active',
      lifecycleState: 'connected',
      enabled: true,
      grantReconciliationStatus: 'ready',
      createdAt: AT,
      updatedAt: AT,
    })
    .run();
  for (const action of ['mail.list', 'mail.read', 'mail.search']) {
    db.insert(connectorOperationRevisions)
      .values({
        id: action,
        providerInstanceId: instanceId,
        toolkit: 'gmail',
        operationSlug: action,
        toolkitVersion: '20261201',
        schemaHash: `sha256:${action}`,
        capabilityClassification: 'read',
        retryPolicy: 'never',
        inputSchemaJson: '{}',
        discoveredAt: AT,
      })
      .run();
    grant('agent', action);
  }
  access = new ConnectorAccessQueryService(db, { ownsAgent: () => true }, registry, {
    revalidatePrincipal: async () => true,
  });
  switches = new SessionConnectorAttachmentStore(db, () => AGENT);
});

describe.each(Object.entries(ALL_MOVES))('%s', (_name, move) => {
  it('keeps an app off when it was turned off for the chat', async () => {
    switches.setState(OLD, MAIL, 'detached');
    expect(await actionsIn(await move())).toEqual([]);
  });

  it('keeps the actions picked for the chat, and a removed one stays removed', async () => {
    switches.setState(OLD, MAIL, 'attached');
    grant('session', 'mail.list');
    grant('session', 'mail.read', AT);
    const moved = await move();
    expect(await actionsIn(moved)).toEqual(['mail.list']);
    expect(recordsOf(moved)).toHaveLength(2);
  });

  it('keeps everything its agent has when nothing was chosen for the chat', async () => {
    const moved = await move();
    expect(recordsOf(moved)).toEqual([]);
    expect(await actionsIn(moved)).toEqual(['mail.list', 'mail.read', 'mail.search']);
  });
});

it('an app turned off for one chat stays on in the agent’s others', async () => {
  switches.setState(OLD, MAIL, 'detached');
  expect(await actionsIn(OLD)).toEqual([]);
  expect(await actionsIn('another-chat')).toHaveLength(3);
});

it('an app stays off when either id of one chat has it off', async () => {
  switches.setState(OLD, MAIL, 'attached');
  switches.setState('the-other-id', MAIL, 'detached');
  grant('session', 'mail.list');
  carryConnectionChoices(db, [OLD, 'the-other-id'], 'new-chat');
  expect(await actionsIn('new-chat')).toEqual([]);
});

it.each(['a seat a person moves', 'a chat carried on when its account is out'])(
  '%s: an app turned off while the summary is written stays off',
  async (name) => {
    claude.getMessageHistory.mockImplementation(async () => {
      switches.setState(OLD, MAIL, 'detached');
      return [{ id: 'm1', role: 'user', content: 'Ship the invoice page' }];
    });
    expect(await actionsIn(await MOVES[name]!())).toEqual([]);
  }
);

it('a new chat that never starts leaves no choices behind', async () => {
  switches.setState(OLD, MAIL, 'attached');
  grant('session', 'mail.list');
  const moved = await MOVES['a chat continued from a usage limit']!();
  expect(recordsOf(moved)).toHaveLength(2);
  expect(discardLimitMove()).toBe(true);
  expect(recordsOf(moved)).toEqual([]);
  expect(recordsOf(OLD)).toHaveLength(2);
});
