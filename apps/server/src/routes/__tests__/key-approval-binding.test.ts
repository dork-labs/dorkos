/**
 * @vitest-environment node
 *
 * A person's yes to a program's key is for that key alone, whichever tool it
 * covers and whichever door carries it. An agent's yes covers the call. The real
 * routes, two real keys and the real gate; only the handlers are stand-ins.
 */
import { Hono } from 'hono';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ApiEnv } from '../../http/api-chain.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import type { AgentToolDeps } from '../../services/core/agent-tool-kit/agent-tool-kit.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import { getAuth } from '../../services/core/auth/index.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../services/core/capabilities/tier-enforcement.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../services/core/capabilities/permission-enforcement.js';
import { createExternalMcpServer } from '../../services/core/mcp-server.js';
import { composeCapabilityRegistryForDocs } from '../../services/core/self-description/dorkos-registry.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { gateResponse } from '../capability-refusals.js';
import type { MarketplaceRouteDeps } from '../marketplace.js';
import { createRouteContext } from '../marketplace/context.js';
import { createMcpRoutes } from '../mcp.js';
import { createShapesRoutes, type ShapesRouterDeps } from '../shapes.js';
import { toolCall } from './room-capabilities-unverified-agent.fixtures.js';
import { roomAuthorInstall } from './room-author-harness.js';

const install = roomAuthorInstall(() => []);

/** Each door, as the URL it answers on. All but Shapes ask about the same call. */
const DOORS = {
  mcp: '/mcp',
  invoke: '/api/capabilities/marketplace.uninstall/invoke',
  marketplace: '/api/test-marketplace/uninstall',
  shapes: '/api/shapes/linear-ops/applications',
} as const;
type Door = keyof typeof DOORS;
const ARGS = { name: 'sentry-monitor' };

type Caller = 'first key' | 'second key' | 'agent' | 'unregistered agent';

let secondKey: string;
/** The door each allowed call reached its handler through. */
let ran: string[];
let approvals: ApprovalService;
/** The key the command line saved at this computer, when a test names one. */
let saved: 'every key' | undefined;

beforeAll(async () => {
  const registry = composeRegistry(
    [
      {
        name: 'marketplace',
        capabilities: [
          {
            ...composeCapabilityRegistryForDocs().get('marketplace.uninstall')!,
            invoke: async () => {
              ran.push('capability');
              return { ok: true };
            },
          },
        ],
      },
    ],
    { logger: noopLogger }
  );
  const { authorize } = createRouteContext({
    capabilityRegistry: () => registry,
  } as unknown as MarketplaceRouteDeps);
  const marketplace = new Hono<ApiEnv>().post('/uninstall', async (c) => {
    const decision = await authorize(c, 'marketplace.uninstall', ARGS);
    if (decision.outcome !== 'allowed') return gateResponse(c, decision);
    ran.push('marketplace');
    return c.json({ ok: true });
  });
  install.serve([
    {
      path: '/mcp',
      routes: createMcpRoutes((caller) =>
        createExternalMcpServer(
          { defaultCwd: '/tmp/test', dorkHome: '/tmp/test-home' } as AgentToolDeps,
          undefined,
          registry,
          caller.identity,
          caller,
          caller.agentIdentityPresented
        )
      ),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    { path: '/api/test-marketplace', routes: marketplace },
    {
      path: '/api/shapes',
      routes: createShapesRoutes({
        applyDeps: {
          manifestResolver: {
            resolve: async () => {
              ran.push('shapes');
              return null;
            },
          },
        },
      } as unknown as ShapesRouterDeps),
    },
  ]);
  const made = await getAuth()!.api.createApiKey({
    body: { userId: install.ownerId(), name: 'second' },
  });
  secondKey = made.key;
});

beforeEach(() => {
  ran = [];
  saved = undefined;
  approvals = new ApprovalService(createTestDb());
  initCapabilityTierGate({ approvals });
  // An agent waits for a person too, so its yes can be told from a key's.
  initPermissionGate({
    readConfig: () => ({ preset: 'full', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => ({ actions: { 'marketplace.uninstall': 'ask' } }),
  });
  let read: string | undefined;
  installProgramReach({
    setting: (id) => {
      read = id;
      return { reach: 'all', level: PROGRAM_LEVELS['Ask first'], wordsTrusted: false };
    },
    seated: () => new Set(),
    savedKeyId: () => (saved ? read : undefined),
  });
});

afterEach(() => {
  installProgramReach(null);
  resetCapabilityTierGate();
  resetPermissionGate();
});

/** Make the call through a door, with an approval token when there is one. */
async function call(caller: Caller, door: Door, approvalToken?: string): Promise<string> {
  const url = DOORS[door];
  // `/mcp` lets nobody in without a key, so an agent there sends its token beside one.
  const req = install.as('program key', 'post', url);
  if (caller === 'agent') req.set('x-test-agent', 'ana');
  if (caller === 'unregistered agent') req.set('x-test-agent', 'ghost');
  if (caller === 'second key') req.set('Authorization', `Bearer ${secondKey}`);
  if (door === 'mcp') {
    req.set('Accept', 'application/json, text/event-stream');
    const token = approvalToken ? { approvalToken } : {};
    return (await req.send(toolCall('marketplace_uninstall', { ...ARGS, ...token }))).text;
  }
  if (approvalToken) req.set('X-DorkOS-Approval', approvalToken);
  return (await req.send(door === 'invoke' ? ARGS : {})).text;
}

/** Ask through a door, have a person say yes, and return the token. */
async function allowed(caller: Caller, door: Door): Promise<string> {
  const asked = await call(caller, door);
  expect(asked).toContain('approval_required');
  approvals.grant(approvals.listPending()[0]!.approvalId);
  return /approvalToken\\*":\s*\\*"([^"\\]+)/.exec(asked)![1]!;
}

describe.each(Object.keys(DOORS) as Door[])('a yes to a key on %s', (door) => {
  it('fits that key alone, once, and another key’s try spends nothing', async () => {
    const token = await allowed('first key', door);
    expect(await call('second key', door, token)).toContain('wrong_action');
    expect(ran).toEqual([]);
    await call('first key', door, token);
    expect(ran).toHaveLength(1);
    expect(await call('first key', door, token)).toContain('already_used');
    expect(ran).toHaveLength(1);
  });

  it('does not fit an agent', async () => {
    const token = await allowed('first key', door);
    expect(await call('agent', door, token)).toContain('wrong_action');
    expect(ran).toEqual([]);
  });
});

describe('a yes to a key', () => {
  it.each([
    ['mcp', 'invoke'],
    ['invoke', 'marketplace'],
    ['marketplace', 'mcp'],
  ] as const)('given on %s fits the same key on %s', async (asked, retried) => {
    const token = await allowed('first key', asked);
    await call('first key', retried, token);
    expect(ran).toHaveLength(1);
  });

  it('names no key on the card', async () => {
    await call('first key', 'invoke');
    expect(JSON.stringify(approvals.listPending())).not.toMatch(/program:|parity/);
  });

  it('fits the command line’s saved key, and only that one', async () => {
    saved = 'every key';
    const token = await allowed('first key', 'invoke');
    expect(await call('second key', 'invoke', token)).toContain('wrong_action');
    await call('first key', 'invoke', token);
    expect(ran).toEqual(['capability']);
  });
});

describe('a yes to an agent', () => {
  it.each(Object.keys(DOORS) as Door[])('covers the call on %s, once', async (door) => {
    const token = await allowed('agent', door);
    await call('unregistered agent', door, token);
    expect(ran).toHaveLength(1);
    expect(await call('agent', door, token)).toContain('already_used');
  });
});
