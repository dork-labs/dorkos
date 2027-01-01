/** Real capability, policy, approval, first metadata and dispatch. Only runtime work is scripted. */
import { expect, it, vi } from 'vitest';
import {
  activityEvents,
  agents,
  approvals as approvalRows,
  auditEvents,
  eq,
  preparedChatStarts,
} from '@dorkos/db';
import type { RequestListener } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import request from '@dorkos/test-utils/supertest';
import { createApiApp } from '../../../../../http/api-chain.js';
import { createHonoApi } from '../../../../../http/hono-api.js';
import { COMPUTER_READS_PORTS } from '../../../../../http/__tests__/computer-reads-registry.js';
import { wirePreparedStarts } from '../../../../../startup/steps/capability-wiring/prepared-starts.js';
import { composeDorkOsCapabilityRegistry } from '../../../self-description/dorkos-registry.js';
import { MainRequestAdmission } from '../../../lifecycle/main-request-admission.js';
import { initAgentIdentityService } from '../../../agent-identity/index.js';
import {
  holdTokenChat,
  forgetAgentTokens,
} from '../../../agent-identity/agent-identity-service.js';
import { agentCredentialDigest } from '../../../capabilities/context/caller-binding.js';
import { createMockSessionWithReading } from '@dorkos/test-utils';
import { createSessionRoutes } from '../../../../../routes/sessions.js';
import { mountSessionRoutes } from '../../../../../routes/__tests__/chat-read-routes.js';
import { wireSessionVisibility } from '../../../../record/audit/wire-session-visibility.js';
import { runtimeRegistry } from '../../../runtime-registry.js';
import { noopLogger } from '@dorkos/shared/logger';
import { writeSessionSettings } from '../../../runtime-seam/save-session-settings.js';
import {
  AGENT,
  answered,
  chats,
  computer,
  db,
  inner,
  launched,
  record,
  releases,
  settle,
} from '../../../../runs/__tests__/hand-over-now.fixture.js';

import { LOWEST_LEVEL } from '../../../../../lib/program-reach/program-reach.js';
import { setRunningChats } from '../../../turn-power/chat-row/chat-key-limit.js';
import { replaceKeyLimit } from '../../../turn-power/chat-row/chat-turn-record.js';
import { setup, setting, starts, owner, identity, input } from './prepare-spin-off.fixture.js';

it('consumes one registry approval, then tightens the stored mode on the one accepted attempt', async () => {
  const f = setup();
  f.config.defaults.actions.session_start = 'ask';
  const ask = await f.prepare().then(
    () => null,
    (err) => err.decision?.payload
  );
  expect(ask?.status).toBe('approval_required');
  expect(db.select().from(preparedChatStarts).all()).toHaveLength(0);
  f.approvals.grant(ask.approvalId);
  const key = await f.prepare({ approvalToken: ask.approvalToken });
  expect(f.audit).toHaveBeenCalledTimes(1);
  expect(setting(key.sessionId)).toMatchObject({ permissionMode: 'acceptEdits', runtime: null });
  expect(launched).toHaveLength(0);
  f.tighten();
  await expect(starts.release(owner, key)).resolves.toMatchObject({ state: 'released' });
  await vi.waitFor(() => expect(answered).toEqual([input.prompt]));
  expect(setting(key.sessionId)).toMatchObject({
    runtime: 'codex',
    model: input.model,
    permissionMode: 'default',
  });
  expect(db.select().from(preparedChatStarts).get()?.plan).toBeNull();
  expect(launched).toHaveLength(1);
  expect(launched[0]!.permissionCeiling).toBeUndefined();
  expect(f.audit).toHaveBeenCalledTimes(1);
  expect(f.approvals.listPending()).toEqual([]);
});

it('refuses a deferred model default or a newly selected billing account before input', async () => {
  const f = setup();
  await expect(f.prepare({ model: undefined })).rejects.toMatchObject({
    payload: { code: 'PREPARATION_UNAVAILABLE' },
  });
  expect(db.select().from(preparedChatStarts).all()).toHaveLength(0);
  const key = await f.prepare();
  computer.accountFacts = async () => ({
    ledger: true,
    chatOpen: false,
    current: {
      id: 'fixture-account',
      label: null,
      main: false,
      room: 'ok',
      usableAgainAt: null,
      liveRuns: 0,
      subscription: true,
    },
    others: [],
  });
  await expect(starts.release(owner, key)).resolves.toMatchObject({ state: 'refused' });
  expect(launched).toEqual([]);
});

it('refuses a new Ask or changed owner before handover, leaving the ordinary capability one-shot', async () => {
  const f = setup();
  const key = await f.prepare();
  f.config.defaults.actions.session_start = 'ask';
  await expect(starts.release(owner, key)).resolves.toMatchObject({ state: 'refused' });
  expect(f.approvals.listPending()).toEqual([]);
  f.config.defaults.actions.session_start = 'allowed';
  await expect(f.prepare({ account: 'named-fixture' })).rejects.toMatchObject({
    payload: { code: 'ACCOUNT_NOT_SUPPORTED' },
  });
  const other = await f.prepare();
  db.update(agents)
    .set({ projectPath: AGENT.home + '-moved' })
    .where(eq(agents.id, owner.id))
    .run();
  await expect(starts.release(owner, other)).resolves.toEqual({ state: 'missing' });
  await expect(f.prepare()).rejects.toThrow('Chat preparation unavailable.');
  db.update(agents).set({ projectPath: AGENT.home }).where(eq(agents.id, owner.id)).run();
  expect(launched).toHaveLength(0);
  starts.cancel(owner, other);
  const ordinary = (await f.registry.invoke('chat.start_spin_off', input, { identity })) as {
    sessionId: string;
  };
  chats.push(ordinary.sessionId);
  await vi.waitFor(() => expect(answered).toEqual([input.prompt]));
  expect(
    db
      .select()
      .from(preparedChatStarts)
      .where(eq(preparedChatStarts.sessionId, ordinary.sessionId))
      .get()
  ).toBeUndefined();
});

it('makes a prepared chat available for ordinary messages after its own release', async () => {
  const { prepare } = setup();
  wireSessionVisibility({ db, accounts: { agentAccountId: () => AGENT.id } });
  const app = createApiApp({ admission: new MainRequestAdmission() });
  mountSessionRoutes(
    app, // with `sessions.get` on the capability mount (DOR-4978)
    createSessionRoutes({ turns: { handOver: record.handOver, port: () => record.port } })
  );
  listener = getRequestListener(app.fetch, {
    overrideGlobalObjects: false,
    autoCleanupIncoming: false,
  });
  const key = await prepare();
  const id = key.sessionId;
  const row = createMockSessionWithReading({ id, cwd: AGENT.home, runtime: 'codex' });
  const sessions = '/api/sessions';
  const chat = sessions + '/' + id;
  const list = async () => {
    inner.listSessions.mockResolvedValueOnce([row]);
    const response = await request(server).get(sessions).query({ cwd: AGENT.home });
    expect(response.status).toBe(200);
    return response.body.sessions.map((s: { id: string }) => s.id);
  };
  const read = () => request(server).get(chat).query({ cwd: AGENT.home });
  const before = setting(id);
  expect(await list()).not.toContain(id);
  for (const response of [
    await read(),
    await request(server).patch(chat).send({ model: input.model }),
    await request(server)
      .post(chat + '/messages')
      .send({ create: true, content: 'Sort another piece.', cwd: AGENT.home }),
  ]) {
    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ code: 'session_not_found' });
  }
  expect(() => writeSessionSettings(db, id, { permissionMode: 'default' })).toThrow();
  await expect(
    runtimeRegistry.persistSessionRuntime(id, 'codex', { kind: 'interactive' }, AGENT.home)
  ).rejects.toThrow();
  expect(setting(id)).toEqual(before);
  expect(launched).toHaveLength(0);
  const released = await starts.release(owner, key);
  expect(released).toMatchObject({ state: 'released' });
  await vi.waitFor(() => expect(releases).toHaveLength(1));
  releases.shift()!();
  await settle();

  expect(await list()).toContain(id);
  inner.getSession.mockResolvedValue(row);
  inner.getSessionCwd = (sessionId) => (sessionId === id ? row.cwd : undefined);
  const response = await read();
  expect(response.status).toBe(200);
  expect(response.body).toMatchObject({ id });

  const followUp = 'Now sort the green pieces.';
  const sent = await request(server)
    .post(chat + '/messages')
    .send({ content: followUp });
  expect(sent.status, JSON.stringify(sent.body)).toBe(202);
  expect(sent.body).toMatchObject({ sessionId: id });
  await vi.waitFor(() => expect(answered).toEqual([input.prompt, followUp]));
  expect(inner.sendMessage).toHaveBeenLastCalledWith(
    id,
    followUp,
    expect.objectContaining({ cwd: AGENT.home })
  );
  expect(setting(id)).toMatchObject({ runtime: 'codex' });
  await expect(starts.release(owner, key)).resolves.toEqual(released);
  expect(db.select({ leaseId: preparedChatStarts.leaseId }).from(preparedChatStarts).all()).toEqual(
    [{ leaseId: key.leaseId }]
  );
});

let listener: RequestListener;
const server = listeningServer((req, res) => listener(req, res));

async function managedStart() {
  const identities = initAgentIdentityService(db);
  const f = setup(true);
  const absent = wirePreparedStarts({ mcpToolDeps: undefined, capabilityRegistry: undefined }, db);
  expect(absent).toBeUndefined();
  // The whole registry carries the document metrics, which declare the account-decision bar.
  const capabilityPorts = {
    ...COMPUTER_READS_PORTS,
    // No connection store is opened here.
    prechecks: { 'connector-store': () => undefined },
  };
  const deps = { capabilities: f.registry, capabilityPorts };
  const app = createHonoApi({ admission: new MainRequestAdmission(), deps });
  const client: { disconnect?: AbortController } = {};
  listener = getRequestListener(
    (req, env) => {
      if (client.disconnect)
        Object.defineProperty(req, 'signal', { value: client.disconnect.signal });
      return app.fetch(req, env);
    },
    {
      overrideGlobalObjects: false,
      autoCleanupIncoming: false,
    }
  );
  const token = await identities.mint(identity);
  const agent = { 'X-DorkOS-Agent': token };
  const supervisor = '12345678-1234-4321-9876-123456789abc';
  holdTokenChat(token, supervisor);
  expect((await identities.resolve(token))?.chatId).toBe(supervisor);
  const root = '/api/runtime-control';

  const post = (path: string) => request(server).post(path).set(agent);
  return { identities, f, absent, deps, client, token, agent, supervisor, root, post };
}

it.each(['cancel', 'tighten', 'tighten without a named chat'])(
  'stops a managed release when the caller changes during admission (%s)',
  async (change) => {
    const { client, supervisor, root, post, token } = await managedStart();
    if (change === 'tighten without a named chat') forgetAgentTokens(token);
    const received = await post(root + '/starts').send(input);
    expect(received.status).toBe(200);
    const { leaseId, v, sessionId, leaseSecret } = received.body;
    chats.push(sessionId);
    const release = () =>
      post(root + '/starts/' + leaseId + '/releases').send({ v, sessionId, leaseSecret });
    const limit = { ...LOWEST_LEVEL, byKey: true } as const;
    if (change === 'cancel') {
      const controller = new AbortController();
      client.disconnect = controller;
      const caps = inner.getCapabilities();
      inner.getCapabilities.mockImplementationOnce(() => {
        controller.abort();
        return caps;
      });
    } else {
      computer.accountFacts = async () => {
        if (change === 'tighten without a named chat')
          setRunningChats((home) => (home === owner.path ? [supervisor] : []));
        replaceKeyLimit(supervisor, limit);
        return { ledger: false };
      };
    }
    try {
      const response = await release();
      client.disconnect = undefined;
      expect(response.body.state).toBe(change === 'cancel' ? 'canceled' : 'refused');
      expect((await release()).body).toEqual(response.body);
      expect(launched).toHaveLength(0);
    } finally {
      if (change === 'tighten without a named chat') setRunningChats(undefined);
      replaceKeyLimit(supervisor, undefined);
    }
  }
);

it('keeps managed starts on the registered agent REST path and approves only the original action', async () => {
  const { identities, f, absent, deps, client, token, agent, supervisor, root, post } =
    await managedStart();
  expect(
    f.registry.capabilities.filter((c) => c.id.startsWith('runtime-control.') && c.surfaces.mcp)
  ).toHaveLength(0);
  expect(
    (
      await request(server)
        .post(root + '/starts')
        .send(input)
    ).status
  ).toBe(401);
  const availability = () => request(server).get(root + '/capabilities');
  expect((await availability()).status).toBe(401);
  deps.capabilities = composeDorkOsCapabilityRegistry({
    logger: noopLogger,
    preparedStarts: absent,
  });
  expect((await availability().set(agent)).status).toBe(404);
  deps.capabilities = f.registry;
  const offered = await availability().set(agent);
  expect(offered.status).toBe(200);
  expect(offered.body).toEqual({
    v: 1,
    preparedStart: { version: 1, ttlSeconds: 120, sameChatId: true },
  });
  expect((await post('/api/capabilities/runtime-control.prepare/invoke').send(input)).status).toBe(
    401
  );
  const start = () => post(root + '/starts');
  // A caller can leave after the request body arrived but before receiving a lease.
  client.disconnect = new AbortController();
  client.disconnect.abort();
  const abandoned = await start().send(input);
  expect(abandoned.status).toBeGreaterThanOrEqual(400);
  expect(Object.hasOwn(abandoned.body, 'leaseSecret')).toBe(false);
  expect(db.select().from(preparedChatStarts).all()).toHaveLength(0);
  client.disconnect = undefined;
  f.config.defaults.actions.session_start = 'ask';
  const ask = await start().send(input);
  expect(ask.status).toBe(202);
  expect(f.approvals.listPending()).toHaveLength(1);
  expect(db.select().from(preparedChatStarts).all()).toHaveLength(0);
  f.approvals.grant(ask.body.approvalId);
  const received = await start().set('X-DorkOS-Approval', ask.body.approvalToken).send(input);
  expect(received.status).toBe(200);
  const { leaseId, sessionId, leaseSecret, expiresAt, v } = received.body;
  chats.push(sessionId);
  expect(v).toBe(1);
  expect(expiresAt).toBeGreaterThan(Date.now());
  expect(launched).toHaveLength(0);
  const path = root + '/starts/' + leaseId;
  const key = { v, sessionId, leaseSecret };
  // An external action gets no parent chat or turn authority from a supervisor's live token.
  const plan = db
    .select()
    .from(preparedChatStarts)
    .where(eq(preparedChatStarts.sessionId, sessionId))
    .get()!.plan!;
  expect(plan.includes(supervisor)).toBe(false);
  const other = { 'X-DorkOS-Agent': await identities.mint(identity) };
  expect((await availability().set(other)).status).toBe(200);
  const control = (op: string) => post(path + '/' + op).send(key);
  for (const [op, resource] of Object.entries({
    status: 'status',
    release: 'releases',
    cancel: 'cancellations',
  })) {
    const route = path + '/' + resource;
    const generic = '/api/capabilities/runtime-control.' + op + '/invoke';
    expect((await request(server).post(route).set(other).send(key)).status).toBe(404);
    expect((await request(server).post(route).send(key)).status).toBe(401);
    expect((await post(generic).send({ ...key, leaseId })).status).toBe(401);
  }
  expect(
    (await post(path + '/status').send({ ...key, prompt: 'Sort another piece.' })).status
  ).toBe(400);
  const status = path + '/status';
  expect((await post(status).send({ ...key, leaseId })).status).toBe(400);
  expect((await post(status + '?v=1').send({ sessionId, leaseSecret })).status).toBe(400);
  const malformed = await post(status).set('Content-Type', 'application/json').send('{');
  expect(malformed.body.code).toBe('malformed_request');
  const padded = (size: number) =>
    post(status).set('Content-Type', 'application/json').send(JSON.stringify(key).padEnd(size));
  expect((await padded(8193)).status).toBe(413);
  expect((await padded(8192)).body).toEqual({ v, sessionId, leaseId, state: 'prepared' });
  expect(received.headers['cache-control']).toBe('no-store');
  // The chat attached to this token acquired a stricter limit while the lease waited.
  const limit = { ...LOWEST_LEVEL, byKey: true } as const;
  replaceKeyLimit(supervisor, limit);
  const released = await control('releases');
  replaceKeyLimit(supervisor, undefined);
  expect(released.body.state).toBe('released');
  expect(released.body.acceptedMessageId).toBeTruthy();
  forgetAgentTokens(token);
  expect((await identities.resolve(token))?.chatId).toBeUndefined();
  expect((await control('releases')).body).toEqual(released.body);
  expect((await control('status')).body).toEqual(released.body);
  await vi.waitFor(() => expect(answered).toEqual([input.prompt]));
  expect(f.approvals.listPending()).toHaveLength(0);
  f.config.defaults.actions.session_start = 'allowed';
  const second = await start().send(input);
  expect(second.status).toBe(200);
  const cancel = await post(root + '/starts/' + second.body.leaseId + '/cancellations').send({
    v,
    sessionId: second.body.sessionId,
    leaseSecret: second.body.leaseSecret,
  });
  expect(cancel.body.state).toBe('canceled');
  expect(setting(second.body.sessionId)).toBeUndefined();
  expect(launched).toHaveLength(1);
  expect(launched[0]!.permissionCeiling).toEqual(limit);
  const actions = db.select().from(auditEvents).all();
  const events = db.select().from(activityEvents).all();
  const approved = actions.filter(
    (row) =>
      row.action === 'mcp.session_start' &&
      row.outcome === 'ok' &&
      JSON.parse(row.links ?? '{}').approvalId === ask.body.approvalId
  );
  expect(approved.length).toBe(1);
  expect(
    events.some(
      (row) =>
        row.resourceId === 'runtime-control.release' && row.eventType === 'capability.invoked'
    )
  ).toBe(true);
  const retained = JSON.stringify([
    actions,
    events,
    db.select().from(approvalRows).all(),
    f.audit.mock.calls,
    released.body,
    cancel.body,
    db.select().from(preparedChatStarts).all(),
  ]);
  expect(retained.includes(leaseSecret)).toBe(false);
  expect(retained.includes(second.body.leaseSecret)).toBe(false);
  const binding = agentCredentialDigest(token);
  expect(retained.includes(binding)).toBe(false);
  const liveOwner = { ...owner, binding };
  expect(starts.canPrepare(liveOwner)).toBe(true);
  expect(starts.canPrepare({ ...liveOwner, id: 'former-agent' })).toBe(false);
  await identities.revoke(owner.path);
  const replacement = await identities.mint(identity);
  expect((await availability().set('X-DorkOS-Agent', replacement)).status).toBe(200);
  expect(starts.canPrepare(liveOwner)).toBe(false);
  expect(starts.status(liveOwner, { ...key, leaseId }).state).toBe('missing');
});
