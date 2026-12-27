/** Real capability, policy, approval, first metadata and dispatch. Only runtime work is scripted. */
import { afterEach, expect, it, vi } from 'vitest';
import '../../../../conversations/chat-origin/__tests__/starter-rows.fixture.js'; // the Mac boot's starter rows
import {
  activityEvents,
  agents,
  approvals as approvalRows,
  auditEvents,
  eq,
  preparedChatStarts,
  sessionMetadata,
} from '@dorkos/db';
import { join } from 'node:path';
import { initConfigManager } from '../../../config-manager.js';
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
import { setAgentPathLookup } from '../../../../mesh/agent-path-lookup.js';
import {
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../../agent-identity/index.js';
import {
  holdTokenChat,
  forgetAgentTokens,
} from '../../../agent-identity/agent-identity-service.js';
import { agentCredentialDigest } from '../../../capabilities/context/caller-binding.js';
import { createMockSessionWithReading } from '@dorkos/test-utils';
import { createSessionRoutes } from '../../../../../routes/sessions.js';
import { mountSessionRoutes } from '../../../../../routes/__tests__/chat-read-routes.js';
import { createCapabilityAttributionObserver } from '../../../agent-identity/capability-attribution.js';
import { ActivityService } from '../../../../record/activity/activity-service.js';
import { AuditLog } from '../../../../record/audit/audit-log.js';
import { AccountIds } from '../../../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../../../record/audit/audit-trail.js';
import { wireSessionVisibility } from '../../../../record/audit/wire-session-visibility.js';
import { resetSessionVisibility } from '../../../../record/audit/session-visibility.js';
import { runtimeRegistry } from '../../../runtime-registry.js';
import { noopLogger } from '@dorkos/shared/logger';
import type { PermissionConfigInput } from '@dorkos/shared/permissions';
import { createCoreToolReach } from '../../../../../startup/agent-tool-reach/core-tool-reach.js';
import {
  preparedComputer,
  recheckRegisteredSpinOff,
} from '../../../../../startup/agent-tool-reach/session-start.js';
import type { AgentToolDeps } from '../../../agent-tool-kit/agent-tool-kit.js';
import { ApprovalService } from '../../../approvals/index.js';
import {
  type CapabilityRegistry,
  composeRegistry,
  initCapabilityTierGate,
  initPermissionGate,
  resetCapabilityTierGate,
  resetPermissionGate,
} from '../../../capabilities/index.js';
import { writeSessionSettings } from '../../../runtime-seam/save-session-settings.js';
import {
  AGENT,
  ROOT,
  answered,
  chats,
  computer,
  db,
  inner,
  launched,
  record,
  releases,
  settle,
  useHandOverNow,
} from '../../../../runs/__tests__/hand-over-now.fixture.js';
import { setSpinOffTurnPort } from '../../../../conversations/chat-messages/startup/spin-off-startup.js';
import { PreparedStartOwner } from '../../../../conversations/chat-messages/spin-off/prepared-start-owner.js';
import { CODEX_APP_SERVER_PERMISSION_MODES } from '../../../../runtimes/codex/runtime-constants.js';
import { chatStartSpinOffToolsDomain } from '../start-spin-off-capability.js';
import { prepareRegisteredSpinOff } from '../prepare-spin-off.js';

useHandOverNow('codex');
const identity = {
  agentPath: AGENT.home,
  displayName: 'Scout',
  createdAt: '2026-01-01T00:00:00.000Z',
};
const owner = { id: AGENT.id, path: AGENT.home };
const input = {
  prompt: 'Sort blue pieces.',
  cwd: AGENT.home,
  runtime: 'codex',
  model: 'fixture-small',
  permissionMode: 'acceptEdits',
};
let starts: PreparedStartOwner;
function setup(managed = false) {
  // The settings give the agent its stop; with none, its starts are held to the lowest level.
  initConfigManager(join(ROOT, 'test-config'));
  setSpinOffTurnPort({ handOver: record.handOver, port: () => record.port });
  inner.getCapabilities.mockReturnValue({
    ...inner.getCapabilities(),
    supportsAccounts: false,
    permissionModes: CODEX_APP_SERVER_PERMISSION_MODES,
  });
  const mesh = {
    listWithPaths: () => db.select().from(agents).all(),
    getByPath: (path: string) => db.select().from(agents).where(eq(agents.projectPath, path)).get(),
  };
  const deps = {
    meshCore: mesh,
    coreReach: createCoreToolReach(),
  } as unknown as AgentToolDeps;
  const config: PermissionConfigInput = {
    preset: 'trusted',
    defaults: { areas: {}, actions: { session_start: 'allowed' } },
  };
  const approvals = new ApprovalService(db);
  let stop: 'act' | 'ask' = 'act';
  initCapabilityTierGate({ approvals });
  initPermissionGate({ readConfig: () => config, personSetFilesAndCommands: () => stop });
  const audit = vi.fn();
  if (managed) {
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({ db, installId: 'fixture', readOwnerAccount: () => null }),
    });
    audit.mockImplementation(createCapabilityAttributionObserver(new ActivityService(db)));
  }
  const refs = {
    mcpToolDeps: deps,
    capabilityRegistry: undefined as CapabilityRegistry | undefined,
  };
  if (managed) setAgentPathLookup(mesh);
  starts = managed
    ? wirePreparedStarts(refs, db)!
    : new PreparedStartOwner(db, {
        computer: preparedComputer,
        boot: record.store.epoch,
        hasRunForKey: record.store.hasRunForKey,
        ownerIsCurrent: (a) =>
          db.select().from(agents).where(eq(agents.id, a.id)).get()?.projectPath === a.path,
        hasLiveSession: () => false,
        writeSettings: writeSessionSettings,
        handOver: record.handOverPrepared,
        revalidate: (agent, start, review) =>
          recheckRegisteredSpinOff(registry, async () => identity, deps)(agent, start, review),
      });
  const services = { logger: noopLogger, operatorDeps: deps };
  const registry: CapabilityRegistry = managed
    ? composeDorkOsCapabilityRegistry({ ...services, preparedStarts: starts }, audit)
    : composeRegistry([chatStartSpinOffToolsDomain], services, audit);
  refs.capabilityRegistry = registry;
  if (!managed) starts.startMaintenance();
  type Options = { model?: string; account?: string; approvalToken?: string };
  const prepare = async ({ approvalToken, ...overrides }: Options = {}) => {
    const caller = { identity, owner, approvalToken };
    const args = { ...input, ...overrides };
    const key = await prepareRegisteredSpinOff(registry, starts, caller, args);
    chats.push(key.sessionId);
    return key;
  };
  const tighten = () => {
    stop = 'ask';
  };
  return { config, approvals, registry, audit, prepare, tighten };
}
afterEach(async () => {
  await starts?.close();
  setSpinOffTurnPort(undefined);
  resetCapabilityTierGate();
  resetPermissionGate();
  resetSessionVisibility();
  resetAgentIdentityService();
  resetAuditTrail();
  setAgentPathLookup(undefined);
});
const setting = (id: string) =>
  db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, id)).get();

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

it('keeps managed starts on the registered agent REST path and approves only the original action', async () => {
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
  listener = getRequestListener(app.fetch, {
    overrideGlobalObjects: false,
    autoCleanupIncoming: false,
  });
  const token = await identities.mint(identity);
  const agent = { 'X-DorkOS-Agent': token };
  const supervisor = '12345678-1234-4321-9876-123456789abc';
  holdTokenChat(token, supervisor);
  expect((await identities.resolve(token))?.chatId).toBe(supervisor);
  const root = '/api/runtime-control';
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
  const post = (path: string) => request(server).post(path).set(agent);
  expect((await post('/api/capabilities/runtime-control.prepare/invoke').send(input)).status).toBe(
    401
  );
  const start = () => post(root + '/starts');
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
  const released = await control('releases');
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
