/**
 * What people hear of messages the relay could not deliver, over the real
 * relay, the adapter the factory builds and the real notices: one for each
 * chat and sender while the chat stays on a computer its agent left (spec
 * `space-computer-contract` §9), and one each for every other failure.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { notifications } from '@dorkos/db';
import { AdapterRegistry, RelayCore, type AdapterConfig } from '@dorkos/relay';
import { loadCeilingMs } from '@dorkos/shared/test-budget';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { eventFanOut } from '../../../services/core/event-fan-out.js';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import {
  NotificationService,
  setNotificationService,
} from '../../../services/notifications/notification-service.js';
import { NotificationStore } from '../../../services/notifications/notification-store.js';
import {
  installRelayPort,
  uninstallRelayPort,
  type RelayPort,
} from '../../../services/relay/__tests__/relay-port-harness.js';
import { createAdapter } from '../../../services/relay/adapter-factory.js';
import { setRelayPlaces } from '../../../services/relay/relay-turns/chat-takes-turns.js';
import type { RelayHeldRuntime } from '../../../services/relay/relay-turns/port-runtime.js';
import { TraceStore } from '../../../services/relay/trace-store.js';
import { tellOfDeadLetter } from '../relay-dead-letters.js';

vi.setConfig({ testTimeout: loadCeilingMs(10_000), hookTimeout: loadCeilingMs(10_000) });

const AGENT = '01JRZ7AGENTRAYP0RT00000000';
const LEFT = '00000000-0000-4000-8000-00000000e15e';
const OTHER_LEFT = '00000000-0000-4000-8000-00000000e15f';
const [ANA, BEN] = ['relay.agent.default.agent-01', 'relay.agent.default.agent-02'];

let port: RelayPort;
let dir: string;
let home: string;
let relay: RelayCore;

beforeEach(async () => {
  port = await installRelayPort();
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'relay-dead-letters-')));
  home = path.join(dir, 'agent');
  port.standAgent(home, AGENT);
  const runtime = new FakeAgentRuntime('claude-code');
  runtimeRegistry.register(runtime);
  runtimeRegistry.setDefault('claude-code');
  setNotificationService(new NotificationService(new NotificationStore(port.db)));
  const traceStore = new TraceStore(port.db);
  const adapterRegistry = new AdapterRegistry();
  relay = new RelayCore({
    dataDir: path.join(dir, 'relay'),
    adapterRegistry,
    traceStore,
    adapterContextBuilder: () => ({ agent: { directory: home, runtime: 'claude-code' } }),
    onDeadLetter: (notice) =>
      tellOfDeadLetter(notice, {
        nameOf: (id) => (id === AGENT ? 'Scout' : undefined),
        ofChat: () => AGENT,
      }),
  });
  const config = { id: 'claude-code', type: 'claude-code', enabled: true, builtin: true };
  const adapter = await createAdapter(
    { ...config, config: {} } as AdapterConfig,
    {
      agentRuntimes: new Map([['claude-code', runtime as unknown as RelayHeldRuntime]]),
      traceStore,
      approvalAuthorizer: () => true,
    },
    path.join(dir, 'adapters.json')
  );
  await adapterRegistry.register(adapter!);
});

afterEach(async () => {
  await relay.close();
  setRelayPlaces(undefined);
  setNotificationService(null);
  uninstallRelayPort();
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** Send words to a chat's own address, and wait until they are kept as a dead letter. */
const send = async (chat: string, from: string) => {
  const { messageId } = await relay.publish(
    `relay.agent.claude-code.${chat}`,
    { content: 'Any news?' },
    { from }
  );
  await vi.waitFor(async () =>
    expect((await relay.getDeadLetters()).map((letter) => letter.messageId)).toContain(messageId)
  );
};
const notices = () => port.db.select().from(notifications).all();

it('tells once for each chat and sender when a chat stays behind, and keeps every message', async () => {
  setRelayPlaces({ staysOn: () => ({}), agentRunsElsewhere: () => true, tellOwner: () => {} });
  const badge = vi.spyOn(eventFanOut, 'broadcast');

  for (const [chat, from] of [
    [LEFT, ANA],
    [LEFT, ANA],
    [LEFT, BEN],
    [OTHER_LEFT, ANA],
    [OTHER_LEFT, ANA],
  ] as const)
    await send(chat, from);

  expect(port.runsOf(LEFT)).toEqual([]);
  await vi.waitFor(() => expect(notices()).toHaveLength(3));
  for (const notice of notices())
    expect(notice).toMatchObject({
      agentId: AGENT,
      body: 'Scout moved to another computer. Its old chat takes no messages.',
    });
  expect(await relay.getDeadLetters()).toHaveLength(5);
  expect(badge.mock.calls.filter(([name]) => name === 'relay_dead_letter')).toHaveLength(5);
});

it('keeps a notice for every message that failed for another reason', async () => {
  setRelayPlaces({
    staysOn: (chat) => (chat === LEFT ? {} : undefined),
    agentRunsElsewhere: () => false,
    tellOwner: () => {},
  });
  await send(LEFT, ANA);
  // An address nothing answers at.
  await relay.publish('relay.nobody.here', { content: 'Any news?' }, { from: ANA });
  await relay.publish('relay.nobody.here', { content: 'Any news?' }, { from: ANA });

  await vi.waitFor(() => expect(notices()).toHaveLength(3));
  const old = notices().filter((notice) => notice.body?.includes('Its old chat'));
  expect(old).toHaveLength(1);
});
