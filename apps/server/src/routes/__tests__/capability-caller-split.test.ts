/**
 * A capability that answers a person and an agent differently (`callerSplit`), on both of the
 * mount's doors: who gets the hold, who gets the card, and what neither can do.
 *
 * @vitest-environment node
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { z } from 'zod';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';

import type { ApiEnv } from '../../http/api-chain.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { KEY_WRITES } from '../../lib/program-reach/key-writes.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import type { AgentIdentity } from '../../services/core/agent-identity/index.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import { resetHeldStepUpsForTests } from '../../services/core/auth/step-up/step-up-holds.js';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
  trustedCaller,
  type CapabilityDefinition,
} from '../../services/core/capabilities/index.js';
import { defineCapability } from '../../services/core/capabilities/capability-definition.js';
import { decideCallerSplit } from '../../services/core/capabilities/caller-split/declaration.js';
import {
  mintCallerSplitPass,
  type CallerSplit,
} from '../../services/core/capabilities/caller-split/side.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

const Name = z.object({ name: z.string() });
const Ran = z.object({ ran: z.string() });
const NOTE = 'a made-up write';

/** Each run: what ran, and the side its handler read. */
let runs: { id: string; split?: CallerSplit; approved: boolean }[] = [];
/** Whom the next request is from, beside its cookie. */
let identity: AgentIdentity | undefined;

const AGENT: AgentIdentity = {
  agentPath: '/projects/tender',
  displayName: 'Tender',
  createdAt: new Date().toISOString(),
};

/** The older action an agent's call is still decided as. */
const older = defineCapability({
  id: 'marketplace.probe_older',
  title: 'Run a made-up package',
  description: 'A made-up older action.',
  tier: 'destructive',
  area: null,
  areaNote: NOTE,
  input: Name,
  output: Ran,
  surfaces: { http: { method: 'post', path: '/api/probe/older' } },
  invoke: async () => ({ ran: 'older' }),
});

/** One an agent's call needs no card for, by an id whose answer to a key is its level. */
const unasked = defineCapability({
  ...older,
  id: 'marketplace.install',
  tier: 'act',
  surfaces: { http: { method: 'post', path: '/api/probe/unasked' } },
});

type Fields = Pick<CapabilityDefinition, 'callerSplit' | 'stepUpHold'>;

/** One split write at `/api/probe/{name}/<verb>`. */
function splitWrite(id: string, verb: string, fields: Partial<Fields>, held = true) {
  return defineCapability({
    id: id as 'marketplace.install_package',
    title: 'Do a made-up write',
    description: 'A made-up write that holds a person and asks about an agent.',
    tier: 'destructive',
    area: null,
    areaNote: NOTE,
    input: Name,
    output: Ran,
    surfaces: {
      http: {
        method: 'post',
        path: `/api/probe/{name}/${verb}`,
        ...(held ? { stepUp: { kind: 'setting' as const, subject: 'which code runs here' } } : {}),
      },
    },
    ...(held
      ? {
          stepUpHold: {
            action: 'marketplace.install' as const,
            statement: (_deps: unknown, input: { name: string }) => ({
              target: input.name,
              input,
              reason: `Install ${input.name}, which can run new code here.`,
            }),
          },
        }
      : {}),
    ...(fields as object),
    invoke: async (_deps, { name }, context) => {
      runs.push({
        id,
        ...(context?.callerSplit ? { split: context.callerSplit } : {}),
        approved: context?.approval !== undefined,
      });
      return { ran: name };
    },
  }) as unknown as CapabilityDefinition;
}

const asOlder = (_deps: unknown, input: unknown) => [{ id: older.id, input }];
const install = splitWrite('marketplace.install_package', 'install', {
  callerSplit: { person: 'held', gateAs: asOlder },
});
const uninstall = splitWrite(
  'marketplace.uninstall_package',
  'uninstall',
  { callerSplit: { person: 'runs-on-path', gateAs: asOlder } },
  false
);
const shape = splitWrite('shapes.apply', 'shape', { callerSplit: { person: 'held' } });

/** Decided as two older actions, the second of which asks. */
const several = splitWrite('marketplace.create_dev_link', 'several', {
  callerSplit: {
    person: 'held',
    gateAs: (_deps, input) => [
      { id: unasked.id, input },
      { id: older.id, input },
    ],
  },
});

const capabilities = [
  older,
  unasked,
  install,
  uninstall,
  several,
] as unknown as CapabilityDefinition[];
const domains = [
  { name: 'marketplace', capabilities },
  { name: 'shapes', capabilities: [shape] },
];
const registry = composeRegistry(domains, { logger: noopLogger });
const approvals = new ApprovalService(createTestDb());
const speaker = new Hono<ApiEnv>().use('*', async (c, next) => {
  if (identity) c.set('agentIdentity', identity);
  await next();
});
let headers: Record<string, string> = {};
const owner = frontDoorStepUpHarness(
  () => [
    { path: '/', routes: speaker },
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: [...capabilities, shape],
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ],
  { headers: () => headers }
);

beforeAll(() => initCapabilityTierGate({ approvals }));
afterAll(() => resetCapabilityTierGate());
beforeEach(() => {
  resetHeldStepUpsForTests();
  runs = [];
  identity = undefined;
  headers = {};
});

type Door = 'path' | 'id';
const VERBS = {
  'marketplace.install_package': 'install',
  'marketplace.uninstall_package': 'uninstall',
  'shapes.apply': 'shape',
} as const;

/** Send one write through one door. */
const send = (id: keyof typeof VERBS, door: Door, token?: string, name = 'northwind') => {
  headers = token ? { 'X-DorkOS-Approval': token } : {};
  return door === 'path'
    ? owner.call('post', `/api/probe/${name}/${VERBS[id]}`).send({})
    : owner.call('post', `/api/capabilities/${id}/invoke`).send({ name });
};
const DOORS = ['path', 'id'] as const;
const HELD = ['marketplace.install_package', 'shapes.apply'] as const;
const heldOnBoth = HELD.flatMap((id) => DOORS.map((door) => [id, door] as const));

describe('a person', () => {
  it.each(heldOnBoth)('%s by %s waits for the confirm, then runs once', async (id, door) => {
    const held = await send(id, door);
    expect(held.status).toBe(428);
    expect(runs).toEqual([]);
    headers = {};
    expect((await owner.confirm(held.body.heldActionId)).body).toMatchObject({
      ok: true,
      status: 200,
      result: { ran: 'northwind' },
    });
    expect(runs).toEqual([{ id, split: { side: 'person' }, approved: false }]);
    expect(approvals.listPending()).toEqual([]);
  });

  it('runs an unheld write on its path, and gets a card by id', async () => {
    expect((await send('marketplace.uninstall_package', 'path')).status).toBe(200);
    expect(runs).toHaveLength(1);
    const asked = await send('marketplace.uninstall_package', 'id');
    expect(asked.status).toBe(202);
    expect(runs).toHaveLength(1);
    approvals.deny(asked.body.approvalId);
  });

  it('confirms nothing an agent is on the other end of', async () => {
    const held = await send('marketplace.install_package', 'path');
    identity = AGENT;
    headers = {};
    const confirmed = await owner.confirm(held.body.heldActionId);
    expect(confirmed.body.ok).not.toBe(true);
    expect(runs).toEqual([]);
  });
});

describe('an agent', () => {
  const all = Object.keys(VERBS) as (keyof typeof VERBS)[];

  it.each(all)('%s waits on one card, whose yes works on the other door', async (id) => {
    for (const door of DOORS) {
      runs = [];
      identity = AGENT;
      const asked = await send(id, door);
      expect(asked.status).toBe(202);
      expect(runs).toEqual([]);
      expect(approvals.getPending(asked.body.approvalId)).toMatchObject({
        capabilityId: id === 'shapes.apply' ? id : older.id,
      });
      approvals.grant(asked.body.approvalId);

      // The yes is for this package alone.
      const token = asked.body.approvalToken as string;
      const other = await send(id, door, token, 'contoso');
      expect(other.status).not.toBe(200);
      expect(runs).toEqual([]);

      const done = await send(id, door === 'path' ? 'id' : 'path', token);
      expect([done.status, done.body]).toEqual([200, { ran: 'northwind' }]);
      expect(runs).toEqual([{ id, split: { side: 'agent' }, approved: true }]);
      expect((await send(id, door, token)).status).not.toBe(200);
      expect(runs).toHaveLength(1);
      for (const { approvalId } of approvals.listPending()) approvals.deny(approvalId);
    }
  });

  it('is decided as every older action named, so a later one still stops it', async () => {
    identity = AGENT;
    const asked = await owner.call('post', '/api/probe/northwind/several').send({});
    expect(asked.status).toBe(202);
    expect(runs).toEqual([]);
    approvals.deny(asked.body.approvalId);
  });

  it.each(all)('%s is refused to one whose access was turned off', async (id) => {
    identity = { ...AGENT, inactive: 'revoked' };
    for (const door of DOORS) {
      const res = await send(id, door);
      expect([res.status, res.body.code]).toEqual([403, 'forbidden']);
    }
    expect(runs).toEqual([]);
    expect(approvals.listPending()).toEqual([]);
  });
});

describe('a program’s key', () => {
  const rows = KEY_WRITES as Record<string, (typeof KEY_WRITES)[string]>;
  afterEach(() => {
    installProgramReach(null);
    rows['marketplace.create_dev_link'] = 'full';
  });

  it.each(Object.values(VERBS))('gets the card on /%s, never the hold', async (verb) => {
    everyKeyReachesAll(PROGRAM_LEVELS['Full autonomy']);
    const { key } = await owner
      .auth()!
      .api.createApiKey({ body: { userId: readOwnerAccount()!.id, name: 'made-up key' } });
    const res = await owner
      .call('post', `/api/probe/northwind/${verb}`)
      .unset('Cookie')
      .set('Authorization', `Bearer ${key}`)
      .send({});
    expect(res.status).toBe(202);
    expect(runs).toEqual([]);
    approvals.deny(res.body.approvalId);
  });

  it('is asked by its level, on both doors, about an older action an agent makes unasked', async () => {
    // A split write whose own answer to a key is its level.
    rows['marketplace.create_dev_link'] = 'level';
    everyKeyReachesAll(PROGRAM_LEVELS['Ask first']);
    const { key } = await owner
      .auth()!
      .api.createApiKey({ body: { userId: readOwnerAccount()!.id, name: 'made-up key' } });
    const asked = async (path: string, body: object) => {
      const res = await owner
        .call('post', path)
        .unset('Cookie')
        .set('Authorization', `Bearer ${key}`)
        .send(body);
      approvals.deny(res.body.approvalId);
      return res.body.capabilityId;
    };
    const byId = '/api/capabilities/marketplace.create_dev_link/invoke';
    expect(await asked(byId, { name: 'northwind' })).toBe(unasked.id);
    // The first of its older actions already asks, so the second is not reached.
    expect(await asked('/api/probe/northwind/several', {})).toBe(unasked.id);
  });
});

describe('below the mount', () => {
  const call = (context: object) =>
    registry.invoke('marketplace.install_package', { name: 'northwind' }, context);

  it('reads a look-alike pass as an agent', async () => {
    await expect(call({ callerSplitPass: { split: { side: 'person' } } })).rejects.toMatchObject({
      decision: { outcome: 'approval_required' },
    });
    expect(runs).toEqual([]);
    for (const { approvalId } of approvals.listPending()) approvals.deny(approvalId);
  });

  it('refuses a person whose membership does not allow the older action', async () => {
    const refusal = { code: 'NOT_ALLOWED_IN_SPACE', error: 'made up' };
    const strict = {
      ...registry,
      memberGateFor: () => ({ allowed: false, refusal }),
    } as unknown as typeof registry;
    const person = { callerSplitPass: mintCallerSplitPass({ side: 'person' }) };
    const input = { name: 'northwind' };
    await expect(
      decideCallerSplit(strict, install, input, person, { logger: noopLogger }, {})
    ).rejects.toMatchObject({ payload: refusal });
  });

  it('asks about several at once only for the one id that may', async () => {
    const card = async () => ({ sentence: 'wants two', detail: 'two', bound: {} });
    const inputs = [{ name: 'northwind' }, { name: 'contoso' }];
    const batched = {
      ...install,
      callerSplit: { person: 'held', gateAs: () => ({ id: unasked.id, inputs, card }) },
    } as unknown as CapabilityDefinition;
    const decide = (capability: CapabilityDefinition) =>
      decideCallerSplit(registry, capability, inputs[0], {}, { logger: noopLogger }, {});
    await expect(decide(batched)).rejects.toThrow(/may not be asked about as a batch/);
    await expect(decide({ ...batched, id: 'marketplace.apply_updates' })).resolves.toBeDefined();
  });

  it('refuses a trusted marker, and a confirmation from no person', async () => {
    const trusted = trustedCaller({
      agentIdentityPresented: false,
      approvalTokenPresented: false,
      user: { userId: readOwnerAccount()!.id, credential: 'cookie' },
    });
    expect(trusted).toBeDefined();
    await expect(call({ trusted })).rejects.toThrow(/takes no trusted marker/);
    await expect(call({ confirmed: {} })).rejects.toMatchObject({
      payload: { code: 'PERSON_ONLY' },
    });
    expect(runs).toEqual([]);
  });
});

describe('composing one', () => {
  const compose = (capability: CapabilityDefinition) => () =>
    composeRegistry([{ name: capability.id.split('.')[0]!, capabilities: [capability] }], {
      logger: noopLogger,
    });

  it.each([
    ['an unlisted id', { ...install, id: 'marketplace.other' }, /may not split/],
    ['a listed id with no split', { ...install, callerSplit: undefined }, /declares callerSplit/],
    [
      'the other person side',
      { ...install, callerSplit: { person: 'runs-on-path' } },
      /must declare the held person side/,
    ],
    ['no hold', { ...shape, stepUpHold: undefined }, /step-up statement/],
    [
      'a hold with a when',
      { ...install, stepUpHold: { ...install.stepUpHold!, when: () => false } },
      /its hold has no when/,
    ],
    [
      'a yes no hold looks for',
      { ...install, id: 'workspaces.delete', callerSplit: { person: 'held-when-shown' } },
      /its hold has a when/,
    ],
    ['a network mode', { ...install, network: 'hold' }, /network/],
  ] as const)('is refused with %s', (_what, capability, why) => {
    expect(compose(capability as unknown as CapabilityDefinition)).toThrow(why);
  });
});
