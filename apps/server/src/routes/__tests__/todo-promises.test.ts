/**
 * The promise doors (spec `heartbeats` §12), served by the capability mount (DOR-4978): anyone
 * lists, a person adds one for an agent, and only a person changes or confirms one here; the
 * promising agent changes its own with `todo_promise_update`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { todoPromiseHttpDomain } from '../../services/todos/todo-http-capabilities.js';
import { todoPromiseWriteDomain } from '../../services/todos/todo-write-capabilities.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { TodoPromiseService, TodoPromiseStore } from '../../services/todos/index.js';
import { TodoConfirm } from '../../services/todos/notice/todo-confirm.js';
import { AGENT_IDENTITY_HEADER } from '../../lib/http/agent-identity-header.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import type { CapabilityRequestFacts } from '../../services/core/capabilities/index.js';
import { todos, eq, type Db } from '@dorkos/db';
import { useProgramKeys } from '../../http/__tests__/program-keys.js';

/** A request a browser marked as another site's: never the person (ADR 261215-195850). */
const CROSS_SITE = { 'Sec-Fetch-Site': 'cross-site' };

vi.mock('../../lib/logger.js', () => ({
  logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

// The `/api` chain reads config (login, the host allowlist); nothing is set.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn().mockReturnValue(null), set: vi.fn() },
}));

const fixtureTarget = swappableServer();
const fixtureServer = fixtureTarget.server;

const AGENTS: Record<string, string> = { '/agents/ana': 'agent-ana', '/agents/bo': 'agent-bo' };

/**
 * Test-only headers, read after the `/api` chain: mark the request as the owner's sign-in arriving
 * over the network on a device not let run agents (as the network listener and the session gate would), or
 * as forwarded from another device. Both reach the doors past the gate, so their own checks are
 * what's tested.
 */
const VIA_NETWORK = 'x-test-via-network';
const FORWARDED_AFTER_GATE = 'x-test-forwarded-for';

// The gate verifies a presented key in every posture (DOR-5313): these are live keys.
useProgramKeys([{ bearer: 'made-up-token', keyId: 'key-made-up-token', userId: 'user-program' }]);

describe('to-do routes', () => {
  let service: TodoPromiseService;
  /** Whether the caller counts as the install's owner; flipped per test. */
  let owner: boolean;
  /** Whether the install has an owner account; flipped per test. */
  let ownerAccount: boolean;
  let db: Db;

  /** A row's stored authority columns. */
  function power(id: string) {
    return db
      .select({ authority: todos.authority, marks: todos.authorityMarks })
      .from(todos)
      .where(eq(todos.id, id))
      .get();
  }

  beforeEach(() => {
    owner = true;
    ownerAccount = true;
    db = createTestDb();
    const store = new TodoPromiseStore(db);
    service = new TodoPromiseService({ store });
    const deps = {
      isOwner: () => owner,
      // The real proof, as the server works it out: these requests carry no session cookie, as a
      // local program's would not.
      personProven: (request: CapabilityRequestFacts) => request.ownerProven,
      ownerExists: () => ownerAccount,
      confirm: new TodoConfirm({
        store,
        reopen: (actor, id, note) =>
          service.update(actor, id, { state: 'open', note, from: 'kept' }),
        wakeNow: (id) => service.wakeNow(id),
      }),
      service,
      pages: store,
      agentExists: (id: string) => Object.values(AGENTS).includes(id),
    };
    const app = honoGroupListener(
      [
        // Every promise door is a capability the mount serves (DOR-4978).
        capabilityGroup(todoPromiseHttpDomain, { todoPromiseHttpDeps: deps }),
        capabilityGroup(todoPromiseWriteDomain, { todoPromiseWriteDeps: deps }),
      ],
      {
        // Stand in for the agent-identity step: the header names a home folder,
        // and an unknown one resolves to nothing (a token that did not verify).
        before: (c, next) => {
          if (c.req.header(VIA_NETWORK)) {
            markIngress(c.env.incoming, 'lan');
            c.set('user', {
              userId: 'user_owner',
              credential: 'cookie',
              sessionId: 'phone',
              route: 'lan',
            });
          }
          const forwarded = c.req.header(FORWARDED_AFTER_GATE);
          if (forwarded) c.env.incoming.headers['x-forwarded-for'] = forwarded;
          const home = c.req.header(AGENT_IDENTITY_HEADER);
          if (home && AGENTS[home]) {
            c.set('agentIdentity', { agentPath: home, displayName: home, createdAt: '' });
          }
          return next();
        },
      }
    );
    fixtureTarget.mount(app);
  });

  afterEach(() => service.stop());

  it("refuses an agent's own token on PATCH, so a Blocked To-dos area can't be skipped (DOR-3936, Security M1)", async () => {
    // This route runs no permission check: an agent changes its promises with
    // todo_promise_update, which the gate decides. Its own token, here, changes nothing.
    const made = service.create('agent-ana', { what: 'Ship it' });
    const before = service.get(made.id);
    const res = await request(fixtureServer)
      .patch(`/api/todo-promises/${made.id}`)
      .set(AGENT_IDENTITY_HEADER, '/agents/ana')
      .send({ state: 'kept' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('person_only');
    expect(res.body.detail).toBe('Agents change their own promises with todo_promise_update.');
    expect(service.get(made.id)).toEqual(before);
  });

  describe('person authority needs proof (DOR-3088, Security Must for PR 2)', () => {
    it('never mints person authority from the open gate once an owner account exists: login off, no agent headers, no cookie', async () => {
      // `isOwner` passes, as it does for any program on this computer with login off. The owner
      // here is the deps' own, which `personProof` does not read, so another site's mark stands in
      // for a request that proves nobody.
      const res = await request(fixtureServer)
        .post('/api/agents/agent-ana/todo-promises')
        .set(CROSS_SITE)
        .send({ what: 'Delete the staging bucket' });
      expect(res.status).toBe(201);
      expect(power(res.body.id)).toEqual({
        authority: 'runtime-default',
        marks: '{"outsider":true}',
      });
    });

    it('lowers a proven person to-do to the stranger bound when an unproven request edits it', async () => {
      const made = service.create(
        'agent-ana',
        { what: 'Ship it' },
        { kind: 'person', proven: true }
      );
      expect(power(made.id)).toEqual({ authority: 'person', marks: '{}' });

      const res = await request(fixtureServer)
        .patch(`/api/todo-promises/${made.id}`)
        .set(CROSS_SITE)
        .send({ state: 'open', dueAt: '2099-10-12T09:00:00Z' });
      expect(res.status).toBe(200);
      expect(power(made.id)).toEqual({ authority: 'runtime-default', marks: '{"outsider":true}' });
    });

    it("marks an agent's own promise when an unproven request writes a note on it, and keeps its power (DOR-4666)", async () => {
      const made = service.create('agent-ana', { what: 'Ship it' });
      // As if made in a turn whose level was known: clean words (a turn with none is marked).
      db.update(todos).set({ authorityMarks: '{}' }).where(eq(todos.id, made.id)).run();
      const before = power(made.id)!;
      expect(before.marks).toBe('{}');

      const res = await request(fixtureServer)
        .patch(`/api/todo-promises/${made.id}`)
        .set(CROSS_SITE)
        .send({ state: 'kept', note: 'Made-up note from a program on this computer' });
      expect(res.status).toBe(200);
      expect(power(made.id)).toEqual({ authority: before.authority, marks: '{"outsider":true}' });
    });
  });

  describe('on an install with no owner account (DOR-3832)', () => {
    beforeEach(() => {
      ownerAccount = false;
    });

    it('saves a promise a person at this computer adds as theirs, not at the stranger bound', async () => {
      const res = await request(fixtureServer)
        .post('/api/agents/agent-ana/todo-promises')
        .send({ what: 'Send Acme the quote' });
      expect(res.status).toBe(201);
      expect(power(res.body.id)).toEqual({ authority: 'person', marks: '{}' });
    });

    it('lets the person drop a promise they added with one click, no note, and keeps it theirs', async () => {
      const added = await request(fixtureServer)
        .post('/api/agents/agent-ana/todo-promises')
        .send({ what: 'Send Acme the quote' });
      const res = await request(fixtureServer)
        .patch(`/api/todo-promises/${added.body.id}`)
        .send({ state: 'dropped' });
      expect(res.status).toBe(200);
      expect(res.body.state).toBe('dropped');
      expect(power(added.body.id)).toEqual({ authority: 'person', marks: '{}' });
    });

    it('never counts a network request as the person: its add is refused, its drop needs a note', async () => {
      const given = service.create(
        'agent-ana',
        { what: 'Ship it' },
        { kind: 'person', proven: true }
      );
      // Adding a promise is done at the computer. In the real app the chain's network rule already
      // refused this path (`network-level.ts`, "Record an agent's promises"), so production is
      // unchanged; this harness skips that rule, and the mount's own network refusal answers.
      const add = await request(fixtureServer)
        .post('/api/agents/agent-ana/todo-promises')
        .set(VIA_NETWORK, '1')
        .send({ what: 'Delete the staging bucket' });
      expect(add.status).toBe(403);
      expect(add.body.code).toBe('not_from_network');
      expect(service.list()).toHaveLength(1);
      const drop = await request(fixtureServer)
        .patch(`/api/todo-promises/${given.id}`)
        .set(VIA_NETWORK, '1')
        .send({ state: 'dropped' });
      expect(drop.status).toBe(400);
      expect(drop.body.code).toBe('invalid_request');
      expect(drop.body.detail).toBe('Say why in a note when declining a to-do.');
      expect(service.get(given.id)!.state).toBe('open');
      expect(power(given.id)).toEqual({ authority: 'person', marks: '{}' });
    });

    it('has the gate ask a forwarded request from another device for a credential first', async () => {
      const given = service.create(
        'agent-ana',
        { what: 'Ship it' },
        { kind: 'person', proven: true }
      );
      const add = await request(fixtureServer)
        .post('/api/agents/agent-ana/todo-promises')
        .set('x-forwarded-for', '203.0.113.7')
        .send({ what: 'Delete the staging bucket' });
      expect(add.status).toBe(401);
      const drop = await request(fixtureServer)
        .patch(`/api/todo-promises/${given.id}`)
        .set('x-forwarded-for', '203.0.113.7')
        .send({ state: 'dropped' });
      expect(drop.status).toBe(401);
      expect(service.list()).toHaveLength(1);
      expect(service.get(given.id)!.state).toBe('open');
    });

    it('never counts a forwarded request that got past the gate as the person', async () => {
      const given = service.create(
        'agent-ana',
        { what: 'Ship it' },
        { kind: 'person', proven: true }
      );
      // The person bar asks another device for a session, so neither runs.
      const add = await request(fixtureServer)
        .post('/api/agents/agent-ana/todo-promises')
        .set(FORWARDED_AFTER_GATE, '203.0.113.7')
        .send({ what: 'Delete the staging bucket' });
      expect(add.status).toBe(403);
      expect(add.body.code).toBe('person_only');
      expect(service.list()).toHaveLength(1);
      const drop = await request(fixtureServer)
        .patch(`/api/todo-promises/${given.id}`)
        .set(FORWARDED_AFTER_GATE, '203.0.113.7')
        .send({ state: 'dropped' });
      expect(drop.status).toBe(403);
      expect(drop.body.code).toBe('person_only');
      expect(service.get(given.id)!.state).toBe('open');
    });

    it('never counts a program sending a credential as the person, even at this computer', async () => {
      // A bearer is a program, not a person: every person-only door refuses it.
      const add = await request(fixtureServer)
        .post('/api/agents/agent-ana/todo-promises')
        .set('authorization', 'Bearer made-up-token')
        .send({ what: 'Delete the staging bucket' });
      expect(add.status).toBe(403);
      expect(add.body.code).toBe('person_only');
      expect(service.list()).toEqual([]);
      const kept = service.create('agent-ana', { what: 'Ship it', to: 'owner' });
      service.update({ kind: 'agent', agentId: 'agent-ana' }, kept.id, { state: 'kept' });
      const change = await request(fixtureServer)
        .patch(`/api/todo-promises/${kept.id}`)
        .set('authorization', 'Bearer made-up-token')
        .send({ state: 'open' });
      expect(change.status).toBe(403);
      expect(change.body.code).toBe('person_only');
      const confirm = await request(fixtureServer)
        .put(`/api/todo-promises/${kept.id}/confirmation`)
        .set('authorization', 'Bearer made-up-token')
        .send({ answer: 'yes' });
      expect(confirm.status).toBe(403);
      expect(confirm.body.code).toBe('person_only');
      expect(service.get(kept.id)!.state).toBe('kept');
    });

    it('lets the /api host guard refuse a request naming another host on the network', async () => {
      const add = await request(fixtureServer)
        .post('/api/agents/agent-ana/todo-promises')
        .set('host', '192.168.1.20:4243')
        .send({ what: 'Delete the staging bucket' });
      expect(add.status).toBe(403);
      expect(service.list()).toEqual([]);
    });

    it('still refuses every agent caller, verified or not, on add and on change', async () => {
      const made = service.create(
        'agent-ana',
        { what: 'Ship it' },
        { kind: 'person', proven: true }
      );
      for (const header of ['/agents/ana', '/agents/bo', 'not-a-token']) {
        const add = await request(fixtureServer)
          .post('/api/agents/agent-ana/todo-promises')
          .set(AGENT_IDENTITY_HEADER, header)
          .send({ what: 'Reply' });
        expect(add.status, header).toBe(403);
        expect(add.body.code, header).toBe('person_only');
        const drop = await request(fixtureServer)
          .patch(`/api/todo-promises/${made.id}`)
          .set(AGENT_IDENTITY_HEADER, header)
          .send({ state: 'dropped' });
        expect(drop.status, header).toBe(403);
        expect(drop.body.code, header).toBe('person_only');
      }
      expect(service.list()).toHaveLength(1);
      expect(service.get(made.id)!.state).toBe('open');
    });
  });

  describe('once an owner account exists, a request that proves nobody is unchanged', () => {
    it('still stores its add at the stranger bound and needs a note to drop one somebody gave', async () => {
      const added = await request(fixtureServer)
        .post('/api/agents/agent-ana/todo-promises')
        .set(CROSS_SITE)
        .send({ what: 'Send Acme the quote' });
      expect(power(added.body.id)).toEqual({
        authority: 'runtime-default',
        marks: '{"outsider":true}',
      });
      const given = service.create(
        'agent-ana',
        { what: 'Ship it' },
        { kind: 'person', proven: true }
      );
      const res = await request(fixtureServer)
        .patch(`/api/todo-promises/${given.id}`)
        .set(CROSS_SITE)
        .send({ state: 'dropped' });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
      expect(service.get(given.id)!.state).toBe('open');
      expect(power(given.id)).toEqual({ authority: 'person', marks: '{}' });
    });

    it('refuses a caller that is not the owner (login on, no owner credential)', async () => {
      const given = service.create(
        'agent-ana',
        { what: 'Ship it' },
        { kind: 'person', proven: true }
      );
      owner = false;
      const add = await request(fixtureServer)
        .post('/api/agents/agent-ana/todo-promises')
        .send({ what: 'Reply' });
      expect(add.status).toBe(403);
      const drop = await request(fixtureServer)
        .patch(`/api/todo-promises/${given.id}`)
        .send({ state: 'dropped' });
      expect(drop.status).toBe(403);
      expect(drop.body.code).toBe('owner_only');
      expect(service.list()).toHaveLength(1);
      expect(service.get(given.id)!.state).toBe('open');
    });
  });

  it('lets a person add a promise for an agent, and anyone list it', async () => {
    const created = await request(fixtureServer)
      .post('/api/agents/agent-ana/todo-promises')
      .send({ what: 'Reply to Acme', to: 'external:Acme', dueAt: '2099-10-11T09:00:00Z' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ agentId: 'agent-ana', state: 'open', overdue: false });

    const listed = await request(fixtureServer)
      .get('/api/todo-promises?agentId=agent-ana')
      .set(AGENT_IDENTITY_HEADER, '/agents/bo');
    expect(listed.status).toBe(200);
    expect(listed.body.todoPromises).toMatchObject([{ what: 'Reply to Acme' }]);
  });

  it('refuses an agent adding one through the person route', async () => {
    const res = await request(fixtureServer)
      .post('/api/agents/agent-ana/todo-promises')
      .set(AGENT_IDENTITY_HEADER, '/agents/ana')
      .send({ what: 'Reply' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('person_only');
    expect(service.list()).toEqual([]);
  });

  it('answers 404 for an agent not on the team, and 400 for a bad body', async () => {
    const unknown = await request(fixtureServer)
      .post('/api/agents/nobody/todo-promises')
      .send({ what: 'Reply' });
    expect(unknown.status).toBe(404);
    const empty = await request(fixtureServer).post('/api/agents/agent-ana/todo-promises').send({});
    expect(empty.status).toBe(400);
  });

  it('lets a person change one, and refuses every agent caller', async () => {
    const made = service.create('agent-ana', { what: 'Ship it' });

    for (const header of ['/agents/ana', '/agents/bo', 'not-a-token']) {
      const res = await request(fixtureServer)
        .patch(`/api/todo-promises/${made.id}`)
        .set(AGENT_IDENTITY_HEADER, header)
        .send({ state: 'open', dueAt: '2099-10-12T09:00:00Z' });
      expect(res.status, header).toBe(403);
      expect(res.body.code, header).toBe('person_only');
    }
    expect(service.get(made.id)!.state).toBe('open');
    expect(service.get(made.id)!.dueAt).toBeNull();

    const person = await request(fixtureServer)
      .patch(`/api/todo-promises/${made.id}`)
      .send({ state: 'kept' });
    expect(person.status).toBe(200);
    expect(person.body.state).toBe('kept');

    const again = await request(fixtureServer)
      .patch(`/api/todo-promises/${made.id}`)
      .send({ state: 'kept' });
    expect(again.status).toBe(400);
    expect(again.body.code).toBe('invalid_request');

    const reopened = await request(fixtureServer)
      .patch(`/api/todo-promises/${made.id}`)
      .send({ state: 'open' });
    expect(reopened.status).toBe(200);
    expect(reopened.body.state).toBe('open');
  });

  it("takes a person's Yes or Not yet on a kept promise, and refuses an agent (DOR-3034)", async () => {
    const confirm = new TodoConfirm({
      store: new TodoPromiseStore(db),
      reopen: (actor, id, note) => service.update(actor, id, { state: 'open', note, from: 'kept' }),
      wakeNow: (id) => service.wakeNow(id),
    });
    const yes = service.create('agent-ana', { what: 'Ship it', to: 'owner' });
    service.update({ kind: 'agent', agentId: 'agent-ana' }, yes.id, { state: 'kept' });
    expect(confirm.ask(yes.id)).toBe(true);

    const agent = await request(fixtureServer)
      .put(`/api/todo-promises/${yes.id}/confirmation`)
      .set(AGENT_IDENTITY_HEADER, '/agents/ana')
      .send({ answer: 'yes' });
    expect(agent.status).toBe(403);
    expect(agent.body.code).toBe('person_only');
    expect(agent.body.detail).toBe('Agents change their own promises with todo_promise_update.');

    const confirmed = await request(fixtureServer)
      .put(`/api/todo-promises/${yes.id}/confirmation`)
      .send({ answer: 'yes' });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.confirmState).toBe('confirmed');
    const twice = await request(fixtureServer)
      .put(`/api/todo-promises/${yes.id}/confirmation`)
      .send({ answer: 'not-yet' });
    expect(twice.body.code).toBe('invalid_request');

    const notYet = service.create('agent-ana', { what: 'Send the deck', to: 'owner' });
    service.update({ kind: 'agent', agentId: 'agent-ana' }, notYet.id, { state: 'kept' });
    confirm.ask(notYet.id);
    const reopened = await request(fixtureServer)
      .put(`/api/todo-promises/${notYet.id}/confirmation`)
      .send({ answer: 'not-yet' });
    expect(reopened.status).toBe(200);
    expect(reopened.body).toMatchObject({ state: 'open', confirmState: 'not-yet' });
  });

  it('refuses a person who is not the owner, on add and on change', async () => {
    const made = service.create('agent-ana', { what: 'Ship it' });
    owner = false;
    const add = await request(fixtureServer)
      .post('/api/agents/agent-ana/todo-promises')
      .send({ what: 'Reply' });
    expect(add.status).toBe(403);
    expect(add.body.code).toBe('owner_only');
    const change = await request(fixtureServer)
      .patch(`/api/todo-promises/${made.id}`)
      .send({ state: 'kept' });
    expect(change.status).toBe(403);
    expect(change.body.code).toBe('owner_only');
    expect(service.get(made.id)!.state).toBe('open');
    expect(service.list({})).toHaveLength(1);
  });

  it('answers 412 precondition_failed when `from` no longer matches', async () => {
    const made = service.create('agent-ana', { what: 'Ship it' });
    const res = await request(fixtureServer)
      .patch(`/api/todo-promises/${made.id}`)
      .send({ state: 'open', from: 'kept' });
    expect(res.status).toBe(412);
    expect(res.body.code).toBe('precondition_failed');
    // The service's own sentence, kept from the hand route (`todo-refusals.ts`).
    expect(res.body.detail).toBe('That promise is open now, not kept. Nothing changed.');
  });

  it('shows the source chat to the owner; an agent never sees it (the next two tests)', async () => {
    service.create('agent-ana', { what: 'Ship it', sourceSessionId: 'chat-1' });
    const mine = await request(fixtureServer).get('/api/todo-promises');
    expect(mine.body.todoPromises[0].sourceSessionId).toBe('chat-1');
  });

  it('serves the promise list to an agent whose token no longer resolves, as the plain route did (DOR-4978)', async () => {
    service.create('agent-ana', { what: 'Ship it', sourceSessionId: 'chat-1' });
    const res = await request(fixtureServer)
      .get('/api/todo-promises')
      .set(AGENT_IDENTITY_HEADER, 'not-a-token');
    expect(res.status).toBe(200);
    expect(res.body.todoPromises[0].sourceSessionId).toBeNull();
  });

  it('reads every promise for an agent too, never with the chat it was made in (DOR-4978)', async () => {
    service.create('agent-ana', { what: 'Ship it', sourceSessionId: 'chat-1' });
    const res = await request(fixtureServer)
      .get('/api/todo-promises')
      .set(AGENT_IDENTITY_HEADER, '/agents/ana');
    expect(res.status).toBe(200);
    expect(res.body.todoPromises[0]).toMatchObject({ what: 'Ship it', sourceSessionId: null });
  });

  it('refuses a past due date with PAST_DUE', async () => {
    const res = await request(fixtureServer)
      .post('/api/agents/agent-ana/todo-promises')
      .send({ what: 'Reply', dueAt: '2020-01-01T00:00:00Z' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('past_due');
  });

  it('answers 404 for an unknown to-do', async () => {
    const res = await request(fixtureServer)
      .patch('/api/todo-promises/nope')
      .send({ state: 'kept' });
    expect(res.status).toBe(404);
  });
});
