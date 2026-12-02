/**
 * A raise of a connection's group reply mode follows the connection-settings
 * rule, as opening its DMs does (DOR-5616): an agent's raise goes on the
 * owner's card, a person's is held for "Confirm it's you", an agent adding a
 * connection that starts wider is refused, and a lowering applies at once. An
 * unknown mode counts as a raise.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import { SLACK_MANIFEST } from '@dorkos/relay';
import { RespondModeSchema } from '@dorkos/shared/relay-schemas';
import { Hono } from 'hono';
import type { ApiEnv } from '../../http/api-chain.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import {
  describeAgentRaiseCapability,
  initAgentRaiseCards,
  resetAgentRaiseCardsForTests,
} from '../../services/core/approvals/agent-raise/agent-raise-cards.js';
import { resetHeldStepUpsForTests } from '../../services/core/auth/step-up/step-up-holds.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import type { AdapterManager } from '../../services/relay/adapter-manager.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { registerSettingRoutes } from '../relay-adapter-setting-routes.js';
import { GROUP_REPLY_ORDER, groupReplyRaises } from '../relay-adapter-grants.js';
import { setTestOwner } from './test-owner.js';

const target = swappableServer();
const ORIGIN = 'http://localhost:4242';
const AGENT = ['X-DorkOS-Agent', 'agent-token'] as const;

let approvals: ApprovalService;
let stored: Record<string, unknown>;
const manager = {
  resolveAdapterName: vi.fn(() => 'Northwind Slack'),
  getManifest: vi.fn(() => SLACK_MANIFEST),
  getAdapter: vi.fn(() => ({
    config: { id: 'sl', type: 'slack', enabled: true, builtin: false, config: stored },
    status: { state: 'connected' },
  })),
  updateConfig: vi.fn(async () => undefined),
  addAdapter: vi.fn(async () => undefined),
};

/** The setting routes, as the owner over their own tunnel, or as the agent Porter. */
function app() {
  const relay = new Hono<ApiEnv>();
  registerSettingRoutes(relay, { adapterManager: manager as unknown as AdapterManager });
  return target.mount(
    honoGroupListener([{ path: '/api/relay', routes: relay }], {
      before: async (c, next) => {
        markIngress(c.env.incoming, 'own-tunnel');
        if (c.req.header(AGENT[0]) === AGENT[1]) {
          c.set('agentIdentity', {
            agentPath: '/made-up/agents/porter',
            displayName: 'Porter',
            createdAt: '2026-11-01T00:00:00.000Z',
          });
        } else {
          c.set('user', {
            userId: 'owner',
            credential: 'cookie',
            sessionId: 'owner-browser',
            route: 'tunnel',
          });
        }
        await next();
      },
    })
  );
}

/** Save a config change on the Slack connection, as the agent or the owner. */
const save = (config: Record<string, unknown>, asAgent = false) => {
  const req = request(app()).patch('/api/relay/adapters/sl/config').set('Origin', ORIGIN);
  return (asAgent ? req.set(AGENT[0], AGENT[1]) : req).send({ config });
};

let home: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-group-reply-'));
  initConfigManager(home);
  configManager.set('auth', { enabled: false });
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

beforeEach(() => {
  setTestOwner('owner');
  approvals = new ApprovalService(createTestDb(), {
    describeCapability: describeAgentRaiseCapability,
  });
  initAgentRaiseCards(approvals);
  resetHeldStepUpsForTests();
  stored = { respondMode: 'mention-only', dmPolicy: 'allowlist', approverAllowlist: 'U0OWNER01' };
  vi.clearAllMocks();
});
afterEach(() => {
  resetAgentRaiseCardsForTests();
  resetHeldStepUpsForTests();
  setTestOwner(null);
});

describe('the group reply mode order', () => {
  it('names every mode the schema has, narrowest first', () => {
    expect([...GROUP_REPLY_ORDER].sort()).toEqual([...RespondModeSchema.options].sort());
    expect(GROUP_REPLY_ORDER).toEqual(['mention-only', 'thread-aware', 'always']);
  });

  it('reads an unknown mode as a raise, on the connection and on one channel', () => {
    expect(groupReplyRaises({ respondMode: 'made-up-mode' }, { respondMode: 'always' })).toEqual([
      { from: 'always', to: 'made-up-mode' },
    ]);
    expect(
      groupReplyRaises({ channelOverrides: { C01: { respondMode: 'made-up-mode' } } }, stored)
    ).toEqual([{ channel: 'C01', from: 'mention-only', to: 'made-up-mode' }]);
  });

  it('reads a stored connection with no mode as the default', () => {
    expect(groupReplyRaises({ respondMode: 'always' }, {})).toEqual([
      { from: 'thread-aware', to: 'always' },
    ]);
    expect(groupReplyRaises({ respondMode: 'mention-only' }, {})).toEqual([]);
  });
});

describe('a raise of a connection’s group reply mode', () => {
  it.each([
    ['the connection’s mode', { respondMode: 'always' }],
    ['one channel’s mode', { channelOverrides: { C01: { respondMode: 'thread-aware' } } }],
  ])('from an agent goes on the owner’s card for %s, and changes nothing', async (_l, config) => {
    const res = await save(config, true);
    expect(res.status).toBe(428);
    expect(res.body.code).toBe('agent_raise_card');
    const card = approvals.listPending()[0];
    expect(approvals.fullDetail(card!.approvalId) ?? card?.detail).toContain('Group replies');
    expect(manager.updateConfig).not.toHaveBeenCalled();
  });

  it('from the owner is held for "Confirm it’s you", and changes nothing', async () => {
    const res = await save({ respondMode: 'always' });
    expect(res.status).toBe(428);
    expect(res.body.code).toBe('step_up_required');
    expect(manager.updateConfig).not.toHaveBeenCalled();
  });

  it('from an agent adding a connection that starts wider is refused', async () => {
    const res = await request(app())
      .post('/api/relay/adapters')
      .set('Origin', ORIGIN)
      .set(AGENT[0], AGENT[1])
      .send({ type: 'slack', id: 'sl2', config: { respondMode: 'always' } });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('owner_only');
    expect(manager.addAdapter).not.toHaveBeenCalled();
  });
});

describe('a lowering of a connection’s group reply mode', () => {
  beforeEach(() => {
    stored = { ...stored, respondMode: 'always' };
  });

  it.each([
    ['an agent', true],
    ['the owner', false],
  ])('from %s applies at once', async (_label, asAgent) => {
    const res = await save({ respondMode: 'mention-only' }, asAgent);
    expect(res.status).toBe(200);
    expect(manager.updateConfig).toHaveBeenCalledOnce();
    expect(approvals.listPending()).toEqual([]);
  });
});

describe('turning a group channel on', () => {
  beforeEach(() => {
    stored = { ...stored, channelOverrides: { C01: { enabled: false }, C02: { enabled: true } } };
  });
  const turnOn = { channelOverrides: { C01: { enabled: true }, C02: { enabled: true } } };
  const addOn = {
    channelOverrides: { C01: { enabled: false }, C02: { enabled: true }, C03: {} },
  };

  it.each([
    ['turning one back on', turnOn],
    ['adding a channel that starts on', addOn],
  ])('from an agent goes on the owner’s card for %s, and changes nothing', async (_l, config) => {
    const res = await save(config, true);
    expect(res.status).toBe(428);
    expect(res.body.code).toBe('agent_raise_card');
    const card = approvals.listPending()[0];
    expect(approvals.fullDetail(card!.approvalId) ?? card?.detail).toContain('→ On');
    expect(manager.updateConfig).not.toHaveBeenCalled();
  });

  it('from the owner is held for "Confirm it’s you", and changes nothing', async () => {
    const res = await save(turnOn);
    expect(res.status).toBe(428);
    expect(res.body.code).toBe('step_up_required');
    expect(manager.updateConfig).not.toHaveBeenCalled();
  });

  it('from an agent adding a connection with a channel on is refused', async () => {
    const res = await request(app())
      .post('/api/relay/adapters')
      .set('Origin', ORIGIN)
      .set(AGENT[0], AGENT[1])
      .send({ type: 'slack', id: 'sl2', config: { channelOverrides: { C01: { enabled: true } } } });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('owner_only');
    expect(manager.addAdapter).not.toHaveBeenCalled();
  });

  it.each([
    ['an agent', true],
    ['the owner', false],
  ])('turned off by %s applies at once', async (_label, asAgent) => {
    const off = { channelOverrides: { C01: { enabled: false }, C02: { enabled: false } } };
    const res = await save(off, asAgent);
    expect(res.status).toBe(200);
    expect(manager.updateConfig).toHaveBeenCalledOnce();
    expect(approvals.listPending()).toEqual([]);
  });
});

// Connection settings are compared in the form the adapter stores: channel rules sent as JSON
// text are read as the rules they hold, and anything that isn't a set of channel rules is a raise.
describe('channel rules sent as text', () => {
  beforeEach(() => {
    stored = { ...stored, channelOverrides: { C01: { enabled: false } } };
  });
  const asText = (rules: unknown) => JSON.stringify(rules);
  const add = (config: Record<string, unknown>, asAgent = false) => {
    const req = request(app()).post('/api/relay/adapters').set('Origin', ORIGIN);
    return (asAgent ? req.set(AGENT[0], AGENT[1]) : req).send({ type: 'slack', id: 'sl2', config });
  };

  it.each([
    ['that turn a channel on', asText({ C01: { enabled: true } })],
    [
      'that widen a channel’s replies',
      asText({ C01: { enabled: false }, C02: { respondMode: 'always' } }),
    ],
    ['that can’t be read', '{"C01": {"enabled": tru'],
    ['that aren’t a set of channel rules', asText([{ C01: { enabled: true } }])],
    ['that hold something other than a rule', asText({ C01: true })],
  ])('from an agent on a save go on the owner’s card when %s', async (_l, rules) => {
    const res = await save({ channelOverrides: rules }, true);
    expect(res.status).toBe(428);
    expect(res.body.code).toBe('agent_raise_card');
    expect(manager.updateConfig).not.toHaveBeenCalled();
  });

  it.each([
    ['that turn a channel on', asText({ C01: { enabled: true } })],
    ['that can’t be read', 'not json'],
    ['that aren’t a set of channel rules', asText(['C01'])],
  ])('from an agent adding a connection are refused when %s', async (_l, rules) => {
    const res = await add({ channelOverrides: rules }, true);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('owner_only');
    expect(manager.addAdapter).not.toHaveBeenCalled();
  });

  it.each([
    ['a save', () => save({ channelOverrides: asText({ C01: { enabled: true } }) })],
    ['an add', () => add({ channelOverrides: asText({ C01: { enabled: true } }) })],
  ])('from the owner are held for "Confirm it’s you" on %s when they widen', async (_l, send) => {
    const res = await send();
    expect(res.status).toBe(428);
    expect(res.body.code).toBe('step_up_required');
    expect(manager.updateConfig).not.toHaveBeenCalled();
    expect(manager.addAdapter).not.toHaveBeenCalled();
  });

  it.each([
    ['the same rules', asText({ C01: { enabled: false } })],
    ['narrower rules', asText({ C01: { enabled: false, respondMode: 'mention-only' } })],
  ])('from an agent apply at once when they hold %s', async (_l, rules) => {
    const saved = await save({ channelOverrides: rules }, true);
    expect(saved.status).toBe(200);
    expect(manager.updateConfig).toHaveBeenCalledOnce();
    const added = await add({ channelOverrides: asText({ C09: { enabled: false } }) }, true);
    expect(added.status).toBe(201);
    expect(manager.addAdapter).toHaveBeenCalledOnce();
  });

  it('count dropping an off channel as turning it on: an unlisted channel is on', async () => {
    const res = await save({ channelOverrides: asText({}) }, true);
    expect(res.status).toBe(428);
    expect(res.body.code).toBe('agent_raise_card');
  });
});
