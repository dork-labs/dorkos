/**
 * What each caller hears from the owner's three settings for a space (who can wake their agents,
 * where agents answer, what teammates' turns may cost): the exact status and body, on every way in.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { spacesDomain } from '../../services/communities/doors/spaces-domain.js';
import { spaceOwnerSettingWrites } from '../../services/communities/doors/space-owner-setting-writes.js';
import type { SpaceOwnerSettings } from '../../services/communities/doors/space-owner-settings.js';
import { configManager } from '../../services/core/config-manager.js';
import { createRoomSubsystem, setRoomService } from '../../services/rooms/index.js';
import { RemoteConnectionNotFoundError } from '../../services/communities/remote/connection-store.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

const REF = 'remote_northwind';
const saved = { from: 'me' as 'me' | 'members', answerIn: ['help'], limit: 5 as number | null };
let byDorkos = false;
let broken: Error | null = null;
const guard = () => {
  if (broken) throw broken;
};

const wake: ReturnType<SpaceOwnerSettings['wakePolicy']> = {
  get: async () => (guard(), saved.from),
  set: async (_ref, _owner, value) => {
    guard();
    saved.from = value;
    // As the store does: the owner's own save clears the mark.
    byDorkos = false;
  },
  setByDorkos: async () => byDorkos,
  getAnswerIn: async () => (guard(), [...saved.answerIn]),
  setAnswerIn: async (_ref, _owner, channels) => {
    guard();
    saved.answerIn = [...channels];
  },
};
const spend: ReturnType<SpaceOwnerSettings['teammateSpend']> = {
  summary: async () => (
    guard(),
    { monthlyLimitUsd: saved.limit, spentUsd: 0, approximate: false, month: '2026-11' }
  ),
  setLimit: async (_ref, _owner, next) => {
    guard();
    saved.limit = next;
  },
};

const deps = {
  logger: noopLogger,
  spaceOwnerSettings: {
    wakePolicy: () => wake,
    teammateSpend: () => spend,
    hasAgentsHere: () => false,
  },
};
const registry = composeRegistry([spacesDomain], deps);
const owner = frontDoorStepUpHarness(() => {
  configManager.set('spaces', { enabled: true, official: { url: '' } });
  setRoomService(createRoomSubsystem({ db: owner.db() }).service);
  return [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: registry.capabilities,
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ];
});

const summary = { spentUsd: 0, approximate: false, month: '2026-11', hasAgentsHere: false };

describe.each([
  ['by path', () => owner.call('get', `/api/community-connections/${REF}/wake-agents-from`)],
  [
    'by id',
    () =>
      owner.call('post', '/api/capabilities/spaces.get_wake_agents_from/invoke').send({ ref: REF }),
  ],
] as const)('reading who can wake your agents, %s', (_door, read) => {
  it('says DorkOS saved the setting only while it did', async () => {
    Object.assign(saved, { from: 'me' });
    byDorkos = true;
    expect((await read()).body).toEqual({ wakeAgentsFrom: 'me', setByDorkos: true });
    byDorkos = false;
    expect((await read()).body).toEqual({ wakeAgentsFrom: 'me' });
  });
});

describe.each([
  [
    'by path',
    (body: object) =>
      owner.call('put', `/api/community-connections/${REF}/wake-agents-from`).send(body),
  ],
  [
    'by id',
    (body: object) =>
      owner
        .call('post', '/api/capabilities/spaces.set_wake_agents_from/invoke')
        .send({ ref: REF, ...body }),
  ],
] as const)('saving who can wake your agents, %s', (_door, save) => {
  it.each(['me', 'members'] as const)(
    'makes %s the owner’s own pick, even when it is the value already saved',
    async (value) => {
      Object.assign(saved, { from: value });
      byDorkos = true;
      const kept = await save({ wakeAgentsFrom: value });
      expect(kept.status, kept.text).toBe(200);
      expect(kept.body).toEqual({ wakeAgentsFrom: value });
      expect(byDorkos).toBe(false);
    }
  );
});

/** One write: a change that adds power, one that takes some away, and a body it refuses. */
const WRITES = [
  {
    name: 'wake-agents-from',
    id: 'spaces.set_wake_agents_from',
    raise: { wakeAgentsFrom: 'members' },
    raised: { wakeAgentsFrom: 'members' },
    requestCode: '3ZB6-RAEE-CNJ6',
    narrow: { wakeAgentsFrom: 'me' },
    narrowed: { wakeAgentsFrom: 'me' },
    bad: { wakeAgentsFrom: 'everyone' },
    badField: 'wakeAgentsFrom',
    badSays: 'Choose who can wake your agents: me or members.',
    network: {
      narrow: 200,
      says: 'Change who can wake your agents on the computer DorkOS runs on.',
    },
    failed: [502, 'The space can’t be reached right now. Try again.'],
  },
  {
    name: 'answer-in',
    id: 'spaces.set_answer_in',
    raise: { answerIn: ['help', '#Welcome', 'welcome'] },
    raised: { answerIn: ['help', 'welcome'] },
    requestCode: 'QBXZ-TXT3-PJ8Q',
    narrow: { answerIn: ['help'] },
    narrowed: { answerIn: ['help'] },
    bad: { answerIn: ['not a name'] },
    badField: 'answerIn',
    badSays: 'List up to 20 channel names, like help or welcome.',
    network: {
      narrow: 200,
      says: 'Change who can wake your agents on the computer DorkOS runs on.',
    },
    failed: [500, 'Couldn’t save where your agents answer. Try again.'],
  },
  {
    name: 'teammate-spend',
    id: 'spaces.set_teammate_spend',
    raise: { monthlyLimitUsd: 50 },
    raised: { monthlyLimitUsd: 50, ...summary },
    requestCode: 'HS7K-FFM4-GHS7',
    narrow: { monthlyLimitUsd: 3 },
    narrowed: { monthlyLimitUsd: 3, ...summary },
    bad: { monthlyLimitUsd: 0 },
    badField: 'monthlyLimitUsd',
    badSays: 'Enter a monthly limit of at least $0.01, or none.',
    network: { narrow: 403, says: 'Change spending limits at this computer.' },
    failed: [500, 'Couldn’t save the monthly limit. Try again.'],
  },
] as const;

describe.each(WRITES)('PUT /api/community-connections/:ref/$name', (write) => {
  const before = { from: 'me', answerIn: ['help'], limit: 5 };
  const url = `/api/community-connections/${REF}/${write.name}`;
  const put = (via: 'direct' | 'own-tunnel' | 'managed' | 'lan' = 'direct', path = url) =>
    owner.call('put', path, via);

  beforeEach(() => {
    broken = null;
    Object.assign(saved, structuredClone(before));
  });

  it.each(['direct', 'own-tunnel', 'managed'] as const)(
    'from %s: less power lands at once, more waits for the owner’s password',
    async (via) => {
      const narrowed = await put(via).send(write.narrow);
      expect(narrowed.status, narrowed.text).toBe(200);
      expect(narrowed.body).toEqual(write.narrowed);

      Object.assign(saved, structuredClone(before));
      const held = await put(via).send(write.raise);
      expect(held.status).toBe(428);
      // The request code is a fingerprint of what the sheet shows and the confirm is bound to.
      expect(held.body).toEqual({
        error: 'Confirm it’s you to do this.',
        code: 'step_up_required',
        heldActionId: expect.any(String),
        expiresAt: expect.any(String),
        requestCode: write.requestCode,
      });
      expect(saved).toEqual(before);
      const confirmed = await owner.confirm(held.body.heldActionId, via);
      expect(confirmed.body).toEqual({ ok: true, status: 200, result: write.raised });
      expect(saved).not.toEqual(before);
    }
  );

  it('from another device on the network: more power is refused, nothing held or saved', async () => {
    const refused = await put('lan').send(write.raise);
    expect(refused.status).toBe(403);
    expect(refused.body.detail).toBe(write.network.says);
    expect(refused.body.heldActionId).toBeUndefined();
    expect(saved).toEqual(before);
    expect((await put('lan').send(write.narrow)).status).toBe(write.network.narrow);
  });

  const byId = (body: object, via: 'direct' | 'lan' = 'direct') =>
    owner.call('post', `/api/capabilities/${write.id}/invoke`, via).send({ ref: REF, ...body });

  it('by id: less power lands at once, more waits for the owner’s password', async () => {
    const narrowed = await byId(write.narrow);
    expect(narrowed.status, narrowed.text).toBe(200);
    Object.assign(saved, structuredClone(before));
    const held = await byId(write.raise);
    expect(held.status).toBe(428);
    expect(saved).toEqual(before);
    expect((await owner.confirm(held.body.heldActionId)).body).toMatchObject({ ok: true });
    expect(saved).not.toEqual(before);
    // An agent hears no hold at all.
    expect((await byId(write.raise).set('x-dorkos-agent', 'made-up')).status).toBe(403);
  });

  it('by id from the network: more power is refused, nothing held or saved', async () => {
    const refused = await byId(write.raise, 'lan');
    expect(refused.status).toBe(403);
    expect(refused.body.heldActionId).toBeUndefined();
    expect(saved).toEqual(before);
    expect((await byId(write.narrow, 'lan')).status).toBe(write.network.narrow);
  });

  it('refuses, never lets by, a call whose hold is handed no owner', async () => {
    const hold = spaceOwnerSettingWrites.find(({ id }) => id === write.id)!.stepUpHold!;
    for (const body of [write.raise, write.narrow]) {
      const asked = async () => hold.when!({ ref: REF, ...body } as never, deps, {});
      await expect(asked()).rejects.toMatchObject({ payload: { code: 'PERSON_ONLY' } });
    }
  });

  it('refuses an agent, another owner and no sign-in, for more power or less', async () => {
    for (const body of [write.raise, write.narrow]) {
      const agent = await put().set('x-dorkos-agent', 'made-up').send(body);
      expect(agent.status).toBe(403);
      expect(agent.body).toMatchObject({
        code: 'person_only',
        detail: 'An agent can’t manage space connections.',
      });
      const stale = await put().set('x-dorkos-community-owner', 'someone-else').send(body);
      expect(stale.status).toBe(412);
      expect(stale.body.code).toBe('owner_changed');
      expect((await put().set('Cookie', '').send(body)).status).toBe(401);
    }
    expect(saved).toEqual(before);
  });

  it('says what a bad body should be, with the field it is about', async () => {
    const bad = await put().send(write.bad);
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ code: 'invalid_request', detail: write.badSays });
    expect(bad.body.issues.fieldErrors).toEqual({ [write.badField]: [expect.any(String)] });
    for (const body of [undefined, { ...write.narrow, more: 1 }]) {
      const refused = await put().send(body);
      expect(refused.status).toBe(400);
      expect(refused.body.detail).toBe(write.badSays);
    }
    expect(saved).toEqual(before);
  });

  it('answers 404 for a bad ref and for a connection that is not there', async () => {
    const badRef = await put('direct', url.replace(REF, 'not.a.ref')).send(write.narrow);
    broken = new RemoteConnectionNotFoundError();
    for (const response of [
      badRef,
      await put().send(write.narrow),
      await put().send(write.raise),
    ]) {
      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({
        code: 'not_found',
        detail: 'That space connection doesn’t exist.',
      });
    }
  });

  it('holds nothing when the setting can’t be read, and says so', async () => {
    broken = new Error('made-up disk failure');
    const [status, detail] = write.failed;
    for (const body of [write.narrow, write.raise]) {
      const failed = await put().send(body);
      expect(failed.status).toBe(status);
      expect(failed.body.detail).toBe(detail);
      expect(failed.body.heldActionId).toBeUndefined();
    }
  });
});
