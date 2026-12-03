import { createRelayToolReach } from '../../../../startup/agent-tool-reach/relay-tool-reach.js';
import type { AgentToolDeps } from '../../../core/agent-tool-kit/agent-tool-kit.js';
import { BindingStore } from '../../../relay/binding-store.js';
import {
  deliverOverRelay,
  type RelayChannelPublisher,
} from '../../../notifications/channels/relay.js';

const adapterId = 'fixture-telegram';
const chatId = 'fixture-recipient';
const stamp = '2026-11-01T00:00:00.000Z';
const from = 'relay.agent.witness.sender';

/** Stable, made-up endpoint and recipient for the native runtime tool witness. */
export const WITNESS_RELAY_MESSAGE = {
  adapterId,
  connectionName: 'Fixture chat connection',
  text: 'The fixture is ready.',
  subject: `relay.human.telegram.${adapterId}.${chatId}`,
  endpoint: 'relay.inbox.fixture-witness',
  from,
} as const;

/** Throwaway chats with distinct visibility rules exercised by the route tools. */
export const WITNESS_ROUTE_CHATS = {
  private: 'fixture-bound-chat',
  shared: 'fixture-shared-chat',
  room: 'fixture-room-chat',
} as const;

type RelayDeps = Pick<
  AgentToolDeps,
  'relayCore' | 'bindingStore' | 'bindingRouter' | 'adapterManager' | 'meshCore' | 'relayReach'
>;

/** Real target selection and consent, ending at a publisher and inbox sink kept in memory. */
export async function relayMessagingWitness(home: string, agentId: string, canInitiate: boolean) {
  const bindingStore = new BindingStore(home);
  const binding = await bindingStore.create({
    adapterId,
    agentId,
    sessionStrategy: 'per-chat',
    canInitiate,
  });
  const other = await bindingStore.create({
    adapterId,
    agentId: 'another-fixture-agent',
    sessionStrategy: 'per-chat',
    canInitiate,
  });
  let sessions = [
    { bindingId: binding.id, chatId, sessionId: WITNESS_ROUTE_CHATS.private },
    { bindingId: other.id, chatId: 'other-recipient', sessionId: WITNESS_ROUTE_CHATS.shared },
    { bindingId: other.id, chatId: 'room-recipient', sessionId: WITNESS_ROUTE_CHATS.room },
  ].map((entry, index) => ({
    ...entry,
    key: entry.chatId,
    scope: 'chat' as const,
    lastActivityAt: index + 1,
  }));
  const bindingRouter = {
    getSessionsByBinding: (id: string) => sessions.filter((entry) => entry.bindingId === id),
    getAllSessions: () => sessions,
    cleanupOrphanedSessions: async (live: Set<string>) => {
      sessions = sessions.filter((entry) => live.has(entry.bindingId));
    },
  };
  const deliveries: { subject: string; from: string; payload: unknown }[] = [];
  const publish: RelayChannelPublisher['publish'] = async (subject, payload, options) => {
    deliveries.push({ subject, from: options.from, payload });
    return { deliveredTo: 1, messageId: 'fixture-published' };
  };
  const relayReach: NonNullable<AgentToolDeps['relayReach']> = {
    ...createRelayToolReach(),
    // This fixture supplies the service state and stops at its own in-memory publisher.
    deliverOverRelay: (request, deps) =>
      deliverOverRelay(request, { ...deps, isRelayEnabled: () => true }),
    noteBeatBypass: () => {},
    notifyAgentNote: () => {},
  };
  let enabled = true;
  const connectionChanges: string[] = [];
  const snapshot = () => ({ config: { id: adapterId, type: 'telegram', enabled } });
  const setEnabled = (id: string, next: boolean) => {
    if (id !== adapterId) throw new Error('Unknown fixture connection');
    connectionChanges.push(next ? 'enable' : 'disable');
    enabled = next;
  };
  const deps = {
    relayCore: {
      listEndpoints: () => [
        {
          subject: WITNESS_RELAY_MESSAGE.endpoint,
          hash: 'fixture-endpoint-hash',
          maildirPath: '/fixture/endpoint',
          registeredAt: stamp,
          owner: { id: agentId },
        },
      ],
      getDispatchInboxTtlMs: () => 1_800_000,
      publish,
    },
    bindingStore,
    bindingRouter,
    adapterManager: {
      getBindingStore: () => bindingStore,
      getBindingRouter: () => bindingRouter,
      getMeshCore: () => ({ getProjectPath: (id: string) => (id === agentId ? home : undefined) }),
      listAdapters: () => [snapshot()],
      getAdapter: (id: string) => (id === adapterId ? snapshot() : undefined),
      resolveAdapterName: (id: string) =>
        id === adapterId ? WITNESS_RELAY_MESSAGE.connectionName : id,
      enable: async (id: string) => setEnabled(id, true),
      disable: async (id: string) => setEnabled(id, false),
      reload: async () => {
        connectionChanges.push('reload');
      },
    },
    meshCore: {
      listWithPaths: () => [{ id: agentId, projectPath: home }],
      getProjectPath: (id: string) => (id === agentId ? home : null),
      getSubjectByPath: (path: string) => (path === home ? { agentId, subject: from } : undefined),
      get: (id: string) => (id === agentId ? { displayName: 'Witness agent' } : undefined),
    },
    relayReach,
  } as unknown as RelayDeps;
  return { deps, deliveries, connectionChanges, bindingStore };
}
