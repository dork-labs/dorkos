/**
 * @vitest-environment node
 *
 * A message the relay delivered, waiting in a chat when its agent moves to another computer (spec
 * `space-computer-contract` §9; step W20): its turn ends, and its sender is answered that nobody
 * will. The adapter the factory builds, over the home startup composes (`two-computers-rig.ts`).
 */
import { tmpdir } from 'node:os';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { AdapterConfig, RelayPublisher } from '@dorkos/relay';
import type { RelayEnvelope } from '@dorkos/shared/relay-schemas';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { initBoundary } from '../../../../lib/boundary.js';
import { RUNNER_LEASE_VIEW_MS } from '../../../../services/core/hub-relay/runner-lease/home-runner-leases.js';
import { runtimeRegistry } from '../../../../services/core/runtime-registry.js';
import { createAdapter } from '../../../../services/relay/adapter-factory.js';
import { setRelayPlaces } from '../../../../services/relay/relay-turns/chat-takes-turns.js';
import {
  setRelayAgentLookup,
  setRelayTurnPort,
  type RelayHeldRuntime,
} from '../../../../services/relay/relay-turns/port-runtime.js';
import { getRunRecord, turnPort } from '../../../../services/runs/index.js';
import { TestHome } from '../../__tests__/two-computers-rig.js';
import { agentRunsElsewhereNow, chatStaysOnNow } from '../../remote-hand-over.js';

vi.setConfig({ testTimeout: 60_000 });

const NOT_ANSWERED = 'The agent could not start on this message, so it was not answered.';

let home: TestHome;
beforeAll(async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  home = await TestHome.start();
  await initBoundary(tmpdir());
  runtimeRegistry.setDb(home.db);
  setRelayTurnPort(turnPort);
  setRelayPlaces({
    staysOn: chatStaysOnNow,
    agentRunsElsewhere: agentRunsElsewhereNow,
    tellOwner: () => {},
  });
}, 60_000);
afterEach(() => home.retire());
afterAll(() => {
  setRelayPlaces(undefined);
  setRelayTurnPort(() => undefined);
  setRelayAgentLookup(() => undefined);
  home?.stop();
  vi.useRealTimers();
});

it.each([
  ['a chat app', 'relay-binding', 'relay.human.telegram.bot-example.private-chat'],
  ['another agent', 'agent-dm', 'relay.agent.default.agent-01'],
  ['an outside sender', 'outside-sender', 'relay.external.http'],
] as const)(
  'answers %s whose waiting message its agent moved away from',
  async (_who, kind, from) => {
    const { a, b, agentId } = await home.twoComputers();
    const folder = home.homeOf(agentId);
    setRelayAgentLookup((at) => (at === folder ? agentId : undefined));
    const { chat } = await home.turn(a, agentId);

    const publish = vi.fn(async (_subject: string, _payload: unknown) => ({
      messageId: 'reply',
      deliveredTo: 1,
    }));
    const adapter = (await createAdapter(
      { id: 'claude-code', type: 'claude-code', enabled: true, config: {} } as AdapterConfig,
      {
        agentRuntimes: new Map([
          ['claude-code', new FakeAgentRuntime('claude-code') as unknown as RelayHeldRuntime],
        ]),
        traceStore: { insertSpan: vi.fn(), updateSpan: vi.fn() } as never,
        approvalAuthorizer: () => true,
      },
      '/tmp/adapters.json'
    ))!;
    await adapter.start({
      publish,
      onSignal: () => () => {},
      subscribe: () => () => {},
    } as unknown as RelayPublisher);

    a.cut();
    await home.pass(5_000);
    const replyTo = `relay.replies.${kind}`;
    const delivered = adapter.deliver(
      `relay.agent.claude-code.${chat}`,
      {
        id: `message-${kind}`,
        subject: `relay.agent.claude-code.${chat}`,
        from,
        replyTo,
        budget: {
          hopCount: 1,
          maxHops: 5,
          ancestorChain: [],
          ttl: Date.now() + 3_600_000,
          callBudgetRemaining: 10,
        },
        createdAt: new Date().toISOString(),
        payload: { content: 'Any news?', cwd: folder, forAgent: folder },
      } as RelayEnvelope,
      { agent: { directory: folder, runtime: 'claude-code' } }
    );
    const waiting = () =>
      getRunRecord()!
        .store.listForChat(chat)
        .find((run) => run.origin?.kind === kind);
    await home.until(() => waiting()?.waitReason === 'computer_away', 10_000);

    expect(home.move(agentId, b).ok).toBe(true);
    await home.until(
      () => home.run(waiting()!.id).status === 'cancelled',
      RUNNER_LEASE_VIEW_MS + 180_000
    );
    expect(await home.answer(delivered)).toMatchObject({ success: false, error: NOT_ANSWERED });
    const told = publish.mock.calls.filter(([subject]) => subject === replyTo);
    expect(JSON.stringify(told)).toContain(NOT_ANSWERED);
    // The sender never reads of a computer.
    expect(JSON.stringify(told)).not.toMatch(/computer|moved|box/i);
    await adapter.stop();
  }
);
