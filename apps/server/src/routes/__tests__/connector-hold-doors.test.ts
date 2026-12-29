/**
 * Cancelling a held connected-app action through its three doors: its path, by id, and the
 * `/mcp` tool (DOR-4978). The real `/api` chain, sign-ins, API key, level gate and hold service;
 * who else may cancel, and what a card says, is in `connector-hold-callers.test.ts`.
 *
 * @vitest-environment node
 */
import { Hono } from 'hono';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { PROGRAM_LEVELS, type ProgramLevelName } from '@dorkos/shared/program-schemas';
import { createTestDb } from '@dorkos/test-utils/db';

import type { ApiEnv } from '../../http/api-chain.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { keyLevelGate } from '../../lib/program-reach/key-level-gate.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { DestructiveHoldService } from '../../services/connectors/execution/destructive-hold.js';
import { connectorHoldDomain } from '../../services/connectors/execution/hold-capabilities.js';
import type { AgentIdentity } from '../../services/core/agent-identity/index.js';
import type { AgentToolDeps } from '../../services/core/agent-tool-kit/agent-tool-kit.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
  type CapabilityDeps,
} from '../../services/core/capabilities/index.js';
import { createExternalMcpServer } from '../../services/core/mcp-server.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { NETWORK_BY_PATH_ONLY } from '../capability-network.js';
import { createMcpRoutes } from '../mcp.js';
import { roomAuthorInstall, type CallerKind } from './room-author-harness.js';
import { toolCall } from './room-capabilities-unverified-agent.fixtures.js';

const ID = 'connectors.cancel_held_action';
const DOORS = ['path', 'id', '/mcp'] as const;
type Door = (typeof DOORS)[number];

const agent = (name: string, chatId?: string): AgentIdentity => ({
  agentPath: `/agents/${name.toLowerCase()}`,
  displayName: name,
  createdAt: '2026-10-01T00:00:00.000Z',
  ...(chatId ? { chatId } : {}),
});
/** The agents a call can be from; Scout asked for the action, in `chat-scout`. */
const AGENTS = {
  another: agent('Atlas', 'chat-atlas'),
  'the one that asked, by name': agent('Scout', 'another-chat'),
  'the one that asked, by its chat': agent('Wren', 'chat-scout'),
  'the one that asked, by the later id of its chat': agent('Wren', 'chat-scout-later'),
};
type AgentName = keyof typeof AGENTS;

const install = roomAuthorInstall(() => []);
/** What Scout asked for, from `chat-scout`. */
const SCOUTS_ACTION = {
  requester: { agentPath: '/agents/scout', name: 'Scout', sessionId: 'chat-scout' },
  action: { actionName: 'Delete message', serviceName: 'Gmail' },
};
let registry: ReturnType<typeof composeRegistry>;
let holds: DestructiveHoldService;
let approvals: ApprovalService;

beforeAll(() => {
  holds = new DestructiveHoldService({
    activity: { tryEmit: async () => true, listByEventTypes: async () => [] },
    notify: vi.fn(async () => ({ notification: {}, deduped: false })) as never,
    push: vi.fn(),
  });
  registry = composeRegistry([connectorHoldDomain], {
    logger: noopLogger,
    connectorExecutionDeps: { holds },
    // Scout's chat has a new id since it asked.
    chatTurnDeps: {
      resolveChat: (chat: string) => (chat === 'chat-scout' ? 'chat-scout-later' : chat),
    },
  } as unknown as CapabilityDeps);
  const ports = { prechecks: { 'connector-store': () => undefined } };
  /** A door, called as the agent `x-test-asker` names, if any. */
  const door = (routes: Hono<ApiEnv>) =>
    new Hono<ApiEnv>()
      .use(async (c, next) => {
        const name = c.req.header('x-test-asker');
        if (name) c.set('agentIdentity', AGENTS[name as AgentName]);
        await next();
      })
      .route('/', routes);
  // The level gate holds the hand-written doors; the mount answers ahead of it
  // (`http/__tests__/key-level-gate-order.test.ts`).
  const handDoor = (routes: Hono<ApiEnv>) =>
    new Hono<ApiEnv>().use(keyLevelGate).route('/', door(routes));
  const { capabilities } = connectorHoldDomain;
  install.serve([
    {
      path: '/mcp',
      routes: handDoor(
        createMcpRoutes((caller) =>
          createExternalMcpServer(
            { defaultCwd: '/tmp/test', dorkHome: '/tmp/test-home' } as AgentToolDeps,
            undefined,
            registry,
            caller.identity,
            caller,
            caller.agentIdentityPresented
          )
        )
      ),
    },
    {
      path: '/api/capabilities',
      routes: handDoor(createCapabilitiesInvokeRoutes(registry, ports)),
    },
    {
      path: '/',
      routes: door(createCapabilityHttpRoutes({ registry: () => registry, capabilities, ports })),
    },
  ]);
});
beforeEach(() => {
  approvals = new ApprovalService(createTestDb());
  initCapabilityTierGate({ approvals });
});
afterEach(() => {
  installProgramReach(null);
  resetCapabilityTierGate();
});

/** Cancel a fresh held action through one door, and say what was answered and who cancelled it. */
async function cancel(door: Door, kind: CallerKind, from: { agent?: AgentName; lan?: true } = {}) {
  const started = await holds.start(SCOUTS_ACTION);
  const { holdId, ended } = started!;
  const req =
    door === 'path'
      ? install.as(kind, 'delete', `/api/connectors/holds/${holdId}`)
      : install.as(kind, 'post', door === 'id' ? `/api/capabilities/${ID}/invoke` : '/mcp');
  if (from.agent) req.set('x-test-asker', from.agent).set('X-DorkOS-Agent', 'made-up-agent-token');
  if (from.lan) req.set('x-test-ingress', 'lan');
  if (door === '/mcp') req.set('Accept', 'application/json, text/event-stream');
  const body = door === '/mcp' ? toolCall('connectors_cancel_held_action', { holdId }) : { holdId };
  const res = await (door === 'path' ? req : req.send(body));
  // Ends a hold still waiting; one already cancelled keeps who cancelled it.
  const waiting = holds.cancellable(holdId) !== undefined;
  if (waiting) holds.cancel(holdId, { kind: 'person' });
  const end = await ended;
  return {
    text: res.text,
    by: waiting || end.outcome !== 'cancelled' ? 'nobody' : end.by,
  };
}

describe.each(DOORS)('cancelling a held action: %s', (door) => {
  it('is another agent’s, named as itself', async () => {
    expect((await cancel(door, 'person, login on', { agent: 'another' })).by).toBe('Atlas');
  });

  it.each([
    'the one that asked, by name',
    'the one that asked, by its chat',
    'the one that asked, by the later id of its chat',
  ] as const)('is never the agent’s own: %s', async (asker) => {
    const { text, by } = await cancel(door, 'person, login on', { agent: asker });
    expect(text).toMatch(door === '/mcp' ? /HOLD_REQUESTER/ : /"code":"forbidden"/);
    expect(by).toBe('nobody');
  });

  it.each([
    ['Read only', /key is Read only/i, 0, 'nobody'],
    ['Ask first', /approval_required/, 1, 'nobody'],
    ['Act', /cancelled/, 0, 'An unidentified caller'],
  ] as const)('goes by the level of a key: %s', async (level, says, cards, by) => {
    everyKeyReachesAll(PROGRAM_LEVELS[level satisfies ProgramLevelName]);
    const answer = await cancel(door, 'program key');
    expect(answer.text).toMatch(says);
    // The kind is what puts the card's words about the 60 seconds on it, whatever the door.
    const kinds = approvals.listPending().map((card) => card.subject?.kind);
    expect(kinds).toEqual(Array(cards).fill('held_action'));
    expect(answer.by).toBe(by);
  });
});

describe('cancelling from a call that names two chats', () => {
  it.each([
    ['its token’s chat asked', 'chat-other', 'chat-scout', 'HOLD_REQUESTER'],
    ['its surface’s chat asked', 'chat-scout', 'chat-other', 'HOLD_REQUESTER'],
    ['neither asked', 'chat-other', 'chat-atlas', undefined],
  ] as const)('when %s', async (_who, sessionId, tokenChat, code) => {
    const { holdId } = (await holds.start(SCOUTS_ACTION))!;
    const call = registry.invoke(ID, { holdId }, { identity: agent('Wren', tokenChat), sessionId });
    if (code) await expect(call).rejects.toMatchObject({ payload: { code } });
    else await expect(call).resolves.toMatchObject({ status: 'cancelled' });
    expect(holds.cancellable(holdId) !== undefined).toBe(code !== undefined);
    holds.cancel(holdId, { kind: 'person' });
  });
});

describe('cancelling a held action from the network', () => {
  it('is on the one list of what the network reaches by its path alone', () => {
    expect([...NETWORK_BY_PATH_ONLY]).toEqual([ID]);
  });

  it.each([
    ['a person', undefined, 'A person'],
    ['an agent', 'another', 'Atlas'],
  ] as const)('is %s’s by its path, and refused by id', async (_who, from, by) => {
    const caller = from ? { agent: from } : {};
    expect((await cancel('path', 'network', caller)).by).toBe(by);
    const byId = await cancel('id', 'network', caller);
    expect(byId.text).toContain('"code":"not_from_network"');
    expect(byId.by).toBe('nobody');
  });

  it('is refused by its path to the agent that asked', async () => {
    for (const asker of [
      'the one that asked, by name',
      'the one that asked, by its chat',
    ] as const) {
      const { text, by } = await cancel('path', 'network', { agent: asker });
      expect(text).toContain('"code":"forbidden"');
      expect(by).toBe('nobody');
    }
  });

  it.each(['path', 'id'] as const)('is no key’s, whatever its level: %s', async (door) => {
    for (const level of ['Ask first', 'Act', 'Full autonomy'] as const) {
      everyKeyReachesAll(PROGRAM_LEVELS[level]);
      const { text, by } = await cancel(door, 'program key', { lan: true });
      expect(text, level).toContain('"code":"not_from_network"');
      expect(by, level).toBe('nobody');
    }
    expect(approvals.listPending()).toEqual([]);
  });
});
