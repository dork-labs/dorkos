/**
 * "Agents you made" (spec `fewer-asks` §7.3, §10 items 4 and 5): only a person
 * marks an agent as one they made or takes it back, through the same bars as
 * every permission write. Marking hands the agent the owner's global choices,
 * so it is refused from the network; each change is one history line with an
 * Undo, and an Undo never re-marks an agent for anyone but a person.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';

import { APPROVAL_TOKEN_HEADER } from '../../services/core/capabilities/index.js';
import { AGENT_IDENTITY_HEADER } from '../../lib/http/agent-identity-header.js';
import { permissionDoors } from './permission-write-mount.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { OwnerMadeRecord } from '../../services/core/permissions/owner-made-record.js';
import {
  listOwnerMade,
  setOwnerMadeBack,
  setOwnerMadeWrites,
} from '../../services/core/permissions/owner-made-writes.js';
import { agentWriter } from '../../services/core/permissions/permission-history.js';
import { createPermissionWorld } from '../../services/core/permissions/__tests__/permission-fixtures.js';
import { initConfigManager } from '../../services/core/config-manager.js';

const DORKBOT_IDENTITY = {
  agentPath: '/agents/dorkbot',
  displayName: 'DorkBot',
  createdAt: new Date().toISOString(),
};

let dir: string;
/** The registry: id → folder. */
let registry: Map<string, string>;
let record: OwnerMadeRecord;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-made-routes-'));
  // The real config, in a throwaway folder: login off, as on a fresh install.
  initConfigManager(path.join(dir, 'home'));
  registry = new Map([
    ['dorkbot', '/home/agents/dorkbot'],
    ['lead', '/work/lead'],
    ['worker', '/work/worker'],
    ['found', '/work/found'],
    ['packaged', '/home/agents/packaged'],
  ]);
  record = new OwnerMadeRecord({
    file: path.join(dir, 'owner-made-agents.json'),
    logger: { warn: vi.fn() },
    agentAt: (folder) => {
      for (const [id, at] of registry) if (at === folder) return { id };
      return undefined;
    },
  });
  record.recordCreation('lead', { kind: 'person' }, '/work/lead');
  record.recordCreation('worker', { kind: 'agent', agentId: 'lead' }, '/work/worker');
});
afterEach(() => {
  setOwnerMadeWrites(undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The list, as `permissions.list_owner_made` on the capability mount reads it. */
const listed = async (page: { cursor?: string; limit: number } = { limit: 200 }) => ({
  body: await listOwnerMade(page),
});

describe('owner-made routes', () => {
  const target = swappableServer();

  function build(
    options: {
      loginEnabled?: boolean;
      agentIdentity?: boolean;
      user?: { userId: string; credential: 'cookie' | 'api-key'; credentialId?: string };
    } = {}
  ) {
    const world = createPermissionWorld({ preset: 'trusted' });
    setOwnerMadeWrites({
      record,
      agents: () =>
        [...registry].map(([id, projectPath]) => ({ id, name: `Agent ${id}`, projectPath })),
      isSystemAgent: (agent) => agent.id === 'dorkbot',
      packageOf: async (folder) => {
        if (folder === '/work/unreadable') throw new Error('the install index is unreadable');
        return folder === '/home/agents/packaged' ? 'helper-pack' : undefined;
      },
      activity: world.activity,
    });
    // An Undo is served by the capability mount (DOR-4978), beside the hand routes.
    const built = honoGroupListener(
      permissionDoors({
        permissions: world.service,
        isLoginEnabled: () => options.loginEnabled === true,
      }),
      {
        before: async (c, next) => {
          if (options.agentIdentity) c.set('agentIdentity', DORKBOT_IDENTITY);
          if (options.user) c.set('user', options.user);
          if (c.req.header('x-test-via') === 'lan') {
            markIngress(c.env.incoming, 'lan');
            c.set('user', { userId: 'owner', credential: 'cookie' });
          }
          await next();
        },
      }
    );
    return { app: target.mount(built) as Server, world };
  }

  const mark = (app: Server, id: string, made: boolean, headers: Record<string, string> = {}) => {
    const req = request(app).put(`/api/agents/${id}/owner-made`);
    for (const [k, v] of Object.entries(headers)) req.set(k, v);
    return req.send({ made, surface: 'agent-page' });
  };

  describe('who may mark an agent', () => {
    it.each([
      ['an agent presenting its header, even unresolved', {}, { [AGENT_IDENTITY_HEADER]: 'x' }],
      ['a resolved agent identity', { agentIdentity: true }, {}],
      ['the holder of an approval token', {}, { [APPROVAL_TOKEN_HEADER]: 'tok' }],
      [
        'a per-user API key, with login on',
        {
          loginEnabled: true,
          user: { userId: 'user_program', credential: 'api-key' as const, credentialId: 'key-1' },
        },
        {},
      ],
    ])('refuses %s, marking, unmarking or answering', async (_who, options, headers) => {
      const { app } = build(options);
      for (const res of [
        await mark(app, 'found', true, headers),
        await mark(app, 'lead', false, headers),
        await (() => {
          const req = request(app).post('/api/permissions/owner-made/answer');
          for (const [k, v] of Object.entries(headers)) req.set(k, v);
          return req.send({ answer: 'confirmed', agentIds: ['found'] });
        })(),
      ]) {
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('person_only');
      }
      expect(record.isOwnerMade('found')).toBe(false);
      expect(record.isOwnerMade('lead')).toBe(true);
      expect(record.promptAnswer()).toBeUndefined();
    });

    it('refuses marking from the network, and lets unmarking from there through', async () => {
      const { app, world } = build();
      const fromLan = await mark(app, 'found', true, { 'x-test-via': 'lan' });
      expect(fromLan.status).toBe(403);
      expect(fromLan.body.code).toBe('not_from_network');
      expect(world.events).toEqual([]);
      expect((await mark(app, 'lead', false, { 'x-test-via': 'lan' })).status).toBe(200);
      expect(record.isOwnerMade('lead')).toBe(false);
    });
  });

  it('a person marks an agent, which then counts, with one history line Undo takes back', async () => {
    const { app, world } = build();
    const res = await mark(app, 'found', true);
    expect(res.status).toBe(200);
    expect(res.body.changes).toEqual([
      expect.objectContaining({ key: { kind: 'owner-made' }, before: null, after: 'marked' }),
    ]);
    expect(record.isOwnerMade('found')).toBe(true);
    expect(world.events).toHaveLength(1);
    expect(world.events[0]!.actorLabel).toBe('Someone on this computer');

    const undo = await request(app).post(
      `/api/permissions/history/${world.events[0]!.id}/reversal`
    );
    expect(undo.status).toBe(200);
    expect(record.isOwnerMade('found')).toBe(false);
    expect(record.markOf('found')).toBeUndefined();
  });

  it('unmarking an agent stops it counting, and the agents it made', async () => {
    const { app } = build();
    expect((await mark(app, 'lead', false)).status).toBe(200);
    expect(record.isOwnerMade('lead')).toBe(false);
    expect(record.isOwnerMade('worker')).toBe(false);
  });

  it('never unmarks DorkBot', async () => {
    const { app } = build();
    const res = await mark(app, 'dorkbot', false);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('conflict');
  });

  it('a mark stops counting once the agent moves, and the list says so', async () => {
    const { app } = build();
    await mark(app, 'found', true);
    registry.set('found', '/elsewhere/found');
    const list = await listed();
    const found = list.body.agents.find((a: { id: string }) => a.id === 'found');
    expect(found).toMatchObject({ ownerMade: false, mark: 'marked', moved: true });
  });

  it("says it couldn't check when the package lookup fails, never made-here or a folder", async () => {
    record.recordCreation('unchecked', { kind: 'person' }, '/work/unreadable');
    registry.set('unchecked', '/work/unreadable');
    build();
    const list = await listed();
    const unchecked = list.body.agents.find((a: { id: string }) => a.id === 'unchecked');
    expect(unchecked?.origin).toEqual({ kind: 'unknown' });
  });

  it('pages the list by agent id, and asks over every agent, not one page', async () => {
    build();
    const first = await listed({ limit: 2 });
    expect(first.body.agents.map((a: { id: string }) => a.id)).toEqual(['dorkbot', 'found']);
    expect(first.body.nextCursor).toBe('found');
    expect(first.body.askPerson).toBe(true);
    const rest = await listed({ limit: 10, cursor: 'found' });
    expect(rest.body.agents.map((a: { id: string }) => a.id)).toEqual([
      'lead',
      'packaged',
      'worker',
    ]);
    expect(rest.body.nextCursor).toBeNull();
  });

  it('lists where each agent came from, a package first', async () => {
    build();
    const list = await listed();
    const origin = (id: string) =>
      list.body.agents.find((a: { id: string }) => a.id === id)?.origin;
    expect(origin('dorkbot')).toEqual({ kind: 'dorkos' });
    expect(origin('lead')).toEqual({ kind: 'made-here' });
    expect(origin('found')).toEqual({ kind: 'folder' });
    expect(list.body.agents.find((a: { id: string }) => a.id === 'lead')?.madeAgents).toBe(1);
    expect(origin('packaged')).toEqual({ kind: 'package', packageName: 'helper-pack' });
    expect(list.body.askPerson).toBe(true);
  });

  it('confirming the one-time question marks the ticked agents in one history line', async () => {
    const { app, world } = build();
    const res = await request(app)
      .post('/api/permissions/owner-made/answer')
      .send({ answer: 'confirmed', agentIds: ['found', 'packaged', 'lead'] });
    expect(res.status).toBe(200);
    // `lead` already counted, so only two marks were written.
    expect(res.body.changes).toHaveLength(2);
    expect(world.events).toHaveLength(1);
    expect(record.isOwnerMade('found')).toBe(true);
    expect(record.promptAnswer()?.answer).toBe('confirmed');
    expect((await listed()).body.askPerson).toBe(false);
  });

  it('a real home with no answer on record asks the question; only the browser suite seeds one', async () => {
    build();
    expect(record.promptAnswer()).toBeUndefined();
    expect((await listed()).body.askPerson).toBe(true);
    expect(fs.existsSync(path.join(dir, 'owner-made-agents.json'))).toBe(true);
    expect(
      JSON.parse(fs.readFileSync(path.join(dir, 'owner-made-agents.json'), 'utf-8')).prompt
    ).toBeUndefined();
  });

  it('dismissing the question marks nothing and stops asking', async () => {
    const { app } = build();
    const res = await request(app)
      .post('/api/permissions/owner-made/answer')
      .send({ answer: 'dismissed', agentIds: ['found'] });
    expect(res.status).toBe(200);
    expect(record.isOwnerMade('found')).toBe(false);
    expect((await listed()).body.askPerson).toBe(false);
  });

  it("an agent can't Undo a person's unmark: the route refuses it, and the write skips it", async () => {
    const { app, world } = build();
    await mark(app, 'lead', false);
    const eventId = world.events[0]!.id;
    const byAgent = await request(app)
      .post(`/api/permissions/history/${eventId}/reversal`)
      .set(AGENT_IDENTITY_HEADER, 'x');
    expect(byAgent.status).toBe(403);
    expect(record.isOwnerMade('lead')).toBe(false);

    // Below the route, too: an agent's writer never puts a mark back.
    const lowered = {
      target: {
        kind: 'agent' as const,
        agentId: 'found',
        agentPath: '/work/found',
        agentName: 'x',
      },
      key: { kind: 'owner-made' as const },
      before: 'marked',
      after: 'unmarked',
    };
    record.setMark('found', 'unmarked', '/work/found');
    const back = setOwnerMadeBack([lowered], agentWriter({ name: 'Some agent' }));
    expect(back.made).toEqual([]);
    expect(record.isOwnerMade('found')).toBe(false);
  });

  it('an Undo never re-marks an agent in a folder it has since left', async () => {
    const { app, world } = build();
    await mark(app, 'found', true);
    await mark(app, 'found', false);
    registry.set('found', '/elsewhere/found');
    const undo = await request(app).post(
      `/api/permissions/history/${world.events[1]!.id}/reversal`
    );
    expect(undo.status).toBe(200);
    expect(undo.body.skipped).toHaveLength(1);
    expect(record.isOwnerMade('found')).toBe(false);
  });

  describe('the Inbox notice for a marked agent that moved (draft 10)', () => {
    const moved = (app: Server, body: object, headers: Record<string, string> = {}) => {
      const req = request(app).post('/api/permissions/owner-made/moved');
      for (const [k, v] of Object.entries(headers)) req.set(k, v);
      return req.send(body);
    };
    const notice = async (id: string) =>
      (await listed()).body.agents.find((a: { id: string }) => a.id === id)?.movedNotice;

    it('says so for a marked agent once it moves, naming the folder it is in now', async () => {
      const { app } = build();
      await mark(app, 'found', true);
      expect(await notice('found')).toBe(false);
      registry.set('found', '/elsewhere/found');
      const found = (await listed()).body.agents.find((a: { id: string }) => a.id === 'found');
      expect(found).toMatchObject({ movedNotice: true, folder: '/elsewhere/found' });
    });

    it('marking again through it makes the agent count, in one history line Undo takes back', async () => {
      const { app, world } = build();
      await mark(app, 'found', true);
      registry.set('found', '/elsewhere/found');
      const res = await moved(app, { marked: ['found'] });
      expect(res.status).toBe(200);
      expect(record.isOwnerMade('found')).toBe(true);
      expect(await notice('found')).toBe(false);
      expect(res.body.eventId).toBe(world.events.at(-1)!.id);
      const undo = await request(app).post(`/api/permissions/history/${res.body.eventId}/reversal`);
      expect(undo.status).toBe(200);
      expect(record.isOwnerMade('found')).toBe(false);
    });

    it('an Undo of marking again never makes it count where a person since unmarked it', async () => {
      const { app } = build();
      await mark(app, 'found', true);
      registry.set('found', '/elsewhere/found');
      const res = await moved(app, { marked: ['found'] });
      registry.set('found', '/work/found');
      await mark(app, 'found', false);
      const undo = await request(app)
        .post(`/api/permissions/history/${res.body.eventId}/reversal`)
        .send({ force: true });
      expect(undo.status).toBe(200);
      expect(record.isOwnerMade('found')).toBe(false);
    });

    it('only a person answers it, and marking again is refused from the network', async () => {
      const { app } = build();
      await mark(app, 'found', true);
      registry.set('found', '/elsewhere/found');
      for (const res of [
        await moved(app, { marked: ['found'] }, { [AGENT_IDENTITY_HEADER]: 'x' }),
        await moved(app, { left: ['found'] }, { [AGENT_IDENTITY_HEADER]: 'x' }),
        await moved(app, { marked: ['found'] }, { [APPROVAL_TOKEN_HEADER]: 'tok' }),
      ]) {
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('person_only');
      }
      const fromLan = await moved(app, { marked: ['found'] }, { 'x-test-via': 'lan' });
      expect(fromLan.body.code).toBe('not_from_network');
      expect(record.isOwnerMade('found')).toBe(false);
      expect(await notice('found')).toBe(true);
    });

    it('never for an agent a person unmarked or nobody marked, and never marks one', async () => {
      const { app, world } = build();
      await mark(app, 'lead', false);
      registry.set('lead', '/elsewhere/lead');
      registry.set('packaged', '/elsewhere/packaged');
      expect(await notice('lead')).toBe(false);
      expect(await notice('packaged')).toBe(false);
      const events = world.events.length;
      const res = await moved(app, { marked: ['lead', 'packaged'] });
      expect(res.status).toBe(200);
      expect(res.body.changes).toEqual([]);
      expect(world.events).toHaveLength(events);
      expect(record.isOwnerMade('lead')).toBe(false);
      expect(record.isOwnerMade('packaged')).toBe(false);
    });

    it('leaving it changes nothing and stays left until the agent moves again', async () => {
      const { app, world } = build();
      await mark(app, 'found', true);
      registry.set('found', '/elsewhere/found');
      const events = world.events.length;
      const res = await moved(app, { left: ['found'] });
      expect(res.status).toBe(200);
      expect(res.body.changes).toEqual([]);
      expect(world.events).toHaveLength(events);
      expect(record.markOf('found')).toMatchObject({ state: 'marked', folder: '/work/found' });
      expect(await notice('found')).toBe(false);
      registry.set('found', '/third/found');
      expect(await notice('found')).toBe(true);
    });
  });
});
