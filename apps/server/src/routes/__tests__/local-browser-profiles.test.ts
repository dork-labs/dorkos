/**
 * Letting an agent use a browser profile waits on the person, and changes nothing until then:
 * `local-browser.share_profile` on its path and on `/invoke`, with a real owner and a real
 * "Confirm it's you". Who the bar refuses is pinned in `local-browser-bar.test.ts`.
 */
import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { createLocalBrowserProfileStore } from '../../services/session/local-browser/profile-store.js';
import { profileLeaseFixture } from '../../services/session/local-browser/__tests__/agent-profile-fixture.js';
import { createBrowserSharePolicy } from '../../services/session/local-browser/agent-profiles/sharing-policy.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { peekHeldStepUp } from '../../services/core/auth/step-up/step-up-holds.js';
import { setComputerOwner } from '../../services/core/computer-owner/computer-owner.js';
import type { LocalBrowserProfileDeps } from '../../services/core/runtime-doors/local-browser/local-browser-door-deps.js';
import { localBrowserDoorDomain } from '../../services/core/runtime-doors/local-browser/local-browser-doors.js';
import type { LocalBrowserService } from '../../services/session/local-browser/service.js';
import { wireLocalBrowserDoors } from '../../startup/steps/capability-wiring/local-browser/local-browser-door-wiring.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

const key = randomBytes(32);
const real = createLocalBrowserProfileStore(createTestDb(), () => key);

let owner: boolean;
let outsideTurn: boolean;
let agents: Record<string, { name: string; projectPath: string }>;
const plain: LocalBrowserProfileDeps = {
  profiles: real,
  agent: (id) => agents[id],
  mayShare: async (agentId, sessionId) => outsideTurn && sessionId === `chat-${agentId}`,
};
/** What the doors read now; a test swaps it for real agent pages. */
let live: LocalBrowserProfileDeps;

/** The doors, reading {@link live} on every call. */
const wired = wireLocalBrowserDoors({} as LocalBrowserService, {
  profiles: new Proxy(real, {
    get: (_target, name) => Reflect.get(live.profiles, name, live.profiles) as unknown,
  }),
  agent: (id) => live.agent(id),
  mayShare: (agentId, sessionId) => live.mayShare!(agentId, sessionId),
});
const registry = composeRegistry([localBrowserDoorDomain], { logger: noopLogger, ...wired });
const harness = frontDoorStepUpHarness(() => [
  capabilityGroup(localBrowserDoorDomain, wired),
  { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
]);

beforeEach(() => {
  owner = true;
  outsideTurn = true;
  agents = { atlas: { name: 'Atlas', projectPath: '/agents/atlas' } };
  live = plain;
  setComputerOwner({ is: () => owner, accountId: () => 'made-up-owner' });
});

/** Ask to share on the path. */
const share = (id: string, agentId = 'atlas', sessionId: string | undefined = `chat-${agentId}`) =>
  harness
    .call(
      'post',
      `/api/local-browser/profiles/${id}/agents${sessionId ? `?sessionId=${sessionId}` : ''}`
    )
    .send({ agentId });

/** Ask to share by id. */
const shareById = (id: string, agentId = 'atlas') =>
  harness
    .call('post', '/api/capabilities/local-browser.share_profile/invoke')
    .send({ id, agentId, sessionId: `chat-${agentId}` });

/** Ask, and return the held action's id. */
async function held(id: string, agentId = 'atlas'): Promise<string> {
  const asked = await share(id, agentId);
  expect(asked.status).toBe(428);
  return asked.body.heldActionId as string;
}

describe('letting an agent use a browser profile', () => {
  it.each([
    ['its path', share],
    ['/invoke', shareById],
  ] as const)('holds for the person on %s, and binds only once they confirm', async (_d, ask) => {
    const profile = real.create('Work');
    const asked = await ask(profile.id);
    expect(asked.status).toBe(428);
    const hold = peekHeldStepUp(asked.body.heldActionId)!;
    expect(hold.statement.kind).toBe('browser-profile.bind');
    // The agent chose its name, so the sentence also names its real folder.
    expect(hold.reason).toBe(
      'Atlas (/agents/atlas) can use everything you’re signed in to in this profile.'
    );
    expect(real.isBound(profile.id, 'atlas', '/agents/atlas')).toBe(false);

    const confirmed = await harness.confirm(asked.body.heldActionId);
    expect(confirmed.status).toBe(200);
    expect(real.isBound(profile.id, 'atlas', '/agents/atlas')).toBe(true);
    expect(real.get(profile.id)?.agentIds).toEqual(['atlas']);
  });

  it('refuses a confirm once the owner changed, in its own words, and binds nothing', async () => {
    const profile = real.create('Work');
    const id = await held(profile.id);
    owner = false;
    const refused = await harness.confirm(id);
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({
      code: 'owner_only',
      detail: 'Only this DorkOS owner, on this computer, can change who uses a profile.',
    });
    expect(real.get(profile.id)?.agentIds).toEqual([]);
    // Another sign-in learns nothing about the hold.
    const other = await harness.confirm(id, 'direct', true);
    expect(other.body.detail).not.toBe(refused.body.detail);
    // Nothing was spent: the owner may still answer.
    owner = true;
    expect((await harness.confirm(id)).status).toBe(200);
  });

  it('refuses while the agent is in a turn, before asking and again on the confirm', async () => {
    const profile = real.create('Work');
    const inTurn = {
      code: 'outside_turn',
      detail: 'Wait until this agent’s turn ends, then share.',
    };
    outsideTurn = false;
    const early = await share(profile.id);
    expect(early.status).toBe(403);
    expect(early.body).toMatchObject(inTurn);

    outsideTurn = true;
    const id = await held(profile.id);
    outsideTurn = false;
    const late = await harness.confirm(id);
    expect(late.body).toMatchObject({ status: 403, result: inTurn });
    expect(real.get(profile.id)?.agentIds).toEqual([]);
  });

  it.each([
    ['moved to another folder', { atlas: { name: 'Atlas', projectPath: '/agents/after' } }],
    ['was removed', {}],
  ])('refuses the confirm when the agent %s after the person was asked', async (_why, after) => {
    const profile = real.create('Work');
    const id = await held(profile.id);
    agents = after;
    const refused = await harness.confirm(id);
    expect(refused.body).toMatchObject({
      status: 404,
      result: { detail: 'That agent no longer exists.' },
    });
    expect(real.get(profile.id)?.agentIds).toEqual([]);
  });

  it('refuses a missing profile, agent or chat, and a body it does not know, holding nothing', async () => {
    const profile = real.create('Work');
    const missing = await share('00000000-0000-4000-8000-000000000000');
    expect([missing.status, missing.body.detail]).toEqual([
      404,
      'That browser profile no longer exists. Refresh and try again.',
    ]);
    expect((await share(profile.id, 'nobody')).status).toBe(404);
    expect((await share(profile.id, 'atlas', '')).status).toBe(403);
    const unknown = await harness
      .call('post', `/api/local-browser/profiles/${profile.id}/agents?sessionId=chat-atlas`)
      .send({ agentId: 'atlas', extra: true });
    expect([unknown.status, unknown.body.detail]).toEqual([
      400,
      'Check your browser choice and try again.',
    ]);
  });
});

it('with two real agent pages open, sharing for chat A binds only agent A', async () => {
  const f = await profileLeaseFixture();
  try {
    await f.personOpen('atlas');
    await f.personOpen('bolt');
    live = {
      profiles: f.profiles,
      mayShare: createBrowserSharePolicy({
        state: (id) => f.service.personState(id),
        agentForSession: async (id) => f.facts.get(id)?.agentPath.split('/').at(-1),
        resolveSessionRuntime: async (id) => ({ type: 'test', bound: f.facts.has(id) }),
        outsideTurn: async () => null,
        runtime: () => ({ getLockInfo: () => null }),
      }),
      agent: (id) =>
        ['atlas', 'bolt'].includes(id) ? { name: id, projectPath: `/agents/${id}` } : undefined,
    };
    expect((await share('default', 'bolt', 'atlas')).status).toBe(403);
    const asked = await share('default', 'atlas', 'atlas');
    expect(asked.status).toBe(428);
    expect((await harness.confirm(asked.body.heldActionId)).status).toBe(200);
    expect(f.profiles.get('default')?.agentIds).toEqual(['atlas']);
  } finally {
    await f.cleanup();
  }
});
