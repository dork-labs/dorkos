/**
 * What the connection routes log when a service fails for no known reason: the request and the
 * error's class, never the words a connected service put in the error.
 */
import { inspect } from 'node:util';
import { defaultKeyHasher } from '@better-auth/api-key';
import { apikey } from '@dorkos/db';
import { problemBody } from '@dorkos/http-kit';
import { noopLogger } from '@dorkos/shared/logger';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { env } from '../../env.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { logger } from '../../lib/logger.js';
import { agentShellDomain } from '../../services/connectors/agent-shell/agent-shell-capabilities.js';
import { createServerPrincipal } from '../../services/connectors/principal/server-principal.js';
import { providerKeyDomain } from '../../services/connectors/provider-keys/provider-key-capabilities.js';
import {
  initConnectorSpending,
  type ConnectorSpendingPort,
} from '../../services/connectors/spending/spending-port.js';
import { spendingDomain } from '../../services/connectors/spending/spending-read-capability.js';
import { connectorDomain } from '../../services/connectors/connector-capabilities.js';
import { connectorHoldDomain } from '../../services/connectors/execution/hold-capabilities.js';
import { composeRegistry, type CapabilityDeps } from '../../services/core/capabilities/index.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createConnectorRoutes, type ConnectorRoutesDeps } from '../connectors.js';
import { withOwnerDoors } from './connector-owner-doors.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

/** A connected service's error, with its words everywhere an error can hold them. */
const fail = () => {
  const cause = new Error('made-up-cause-words');
  throw Object.assign(new TypeError('made-up-message-words', { cause }), {
    code: 'made-up-service-code',
  });
};

const OWNER = { kind: 'local_install', installationId: 'northwind-install' } as const;
const health = { migrationHealth: () => ({ status: 'ready', migrated: false }) as const };
const deps = {
  registry: health,
  connectorRegistry: health,
  resolveOwner: () => OWNER,
  loginEnabled: () => true,
  trustedOrigins: () => [`http://localhost:${env.DORKOS_PORT}`],
  isAccountOwner: () => true,
  query: {
    listConnections: fail,
    disconnectImpact: fail,
    everyAgentGrants: fail,
    agentConnections: fail,
    sessionConnections: fail,
    catalog: fail,
    createdAtOf: fail,
  },
  logos: { get: fail },
  lifecycle: { rename: fail, remove: fail, pause: fail, disconnect: fail, resume: fail },
  signIns: { refreshOnDemand: fail },
  authentication: { poll: fail, start: fail, reconnect: fail },
  actions: { list: fail },
  sessionAccess: { setAccess: fail },
  reviews: { get: fail, list: fail, create: fail, getProgramStatus: fail, resolve: fail },
  reconciliation: { preview: fail, apply: fail, revokeEveryAgent: fail },
  exclusions: { list: fail, leaveOut: fail, letBackIn: fail },
  agentRequests: {
    listForOwner: fail,
    getForOwner: fail,
    resolve: fail,
    startAuthentication: fail,
    pollAuthentication: fail,
  },
  agentApprovals: fail,
  usage: {
    listOperatorUsage: fail,
    listConnections: fail,
    listOperations: fail,
    listAgentUsage: fail,
  },
  narrowing: { undo: fail },
  allowances: { list: fail, allow: fail, stop: fail },
  teamReads: { db: { select: fail } },
  pullRequestStates: { read: fail },
  ledger: { page: fail, find: fail },
  writesBack: { readWritesBack: fail, setWritesBack: fail },
  miniAppAccess: () => ({ list: fail, revoke: fail }),
  // What the program routes and the smaller hand groups read.
  programPrincipals: {
    mint: () => createServerPrincipal({ kind: 'program', owner: OWNER, credentialId: 'key-a' }),
  },
  authorization: { capabilityIdForTarget: fail },
  eventAccess: { listSubscriptions: fail },
};
const providers = {
  bootstrapper: {
    ...health,
    credentialNameFor: () => 'made-up-key-name',
    listStatuses: fail,
    appConnections: fail,
  },
  credentialStore: { delete: fail, put: fail },
};
const groups = () =>
  createConnectorRoutes({
    providers,
    events: { ...deps, store: {} },
    management: deps,
    resources: deps,
    execution: deps,
    miniAppAccess: { ...deps, access: () => ({ describe: fail }) },
  } as unknown as ConnectorRoutesDeps);
const ports = { accountDecision: deps, prechecks: { 'connector-store': () => undefined } };
const holds = { connectorExecutionDeps: { holds: { cancel: fail, cancellable: () => ({}) } } };
const tools = composeRegistry([connectorDomain, connectorHoldDomain], {
  logger: noopLogger,
  connectorDeps: { catalog: fail, registry: { assertAvailable: () => {} } },
  ...holds,
} as unknown as Parameters<typeof composeRegistry>[1]);
const owner = frontDoorStepUpHarness(() => [
  { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(tools) },
  capabilityGroup(spendingDomain, {}, ports),
  capabilityGroup(
    providerKeyDomain,
    { providerKeyDeps: providers } as unknown as Partial<CapabilityDeps>,
    ports
  ),
  capabilityGroup(connectorHoldDomain, holds as unknown as Partial<CapabilityDeps>, ports),
  ...withOwnerDoors(groups, deps),
]);

/** A program's own sign-in, in place of the owner's. */
const PROGRAM = { Cookie: '', Authorization: 'Bearer made-up-program-key' };
/** A browser opening a page, which the mini app access page asks for. */
const PAGE_LOAD = { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' };

type Verb = 'get' | 'post' | 'put' | 'patch' | 'delete';

const LINE = '[Connectors] Connection request failed';
const ACCOUNT = '/connections/connection-a';
const REQUEST = '/agent-requests/request-a';
const ROW = { connectionId: 'connection-a', requestId: 'request-a', createdAt: '2026-12-01' };
const ALLOWANCE = { scope: 'linear-issues', teams: ['team-north'] };
const REVIEW = {
  action: { version: 1, kind: 'pause', connectionId: 'connection-a' },
  idempotencyKey: 'pause-a',
};
const RUN = {
  agentId: 'agent-a',
  connectionId: 'connection-a',
  operationRevisionId: 'revision-a',
  arguments: {},
};

/** The whole answer of a request that failed for no known reason. */
const failed = (detail: string) => problemBody('internal_error', { detail });
const APP_FAILED = failed('DorkOS couldn’t finish that for this app. Try again.');
const ACTION_FAILED = failed('DorkOS hit an error running that action. Try again.');

/** The two error lines of a door that hands the mount a fixed sentence. */
const fixedSentenceLines = (id: string) => [
  [LINE, { id, error: 'TypeError' }],
  ['[capabilities] invoke failed', { id, err: new Error('A connection service failed.') }],
];

/**
 * Call a route (under `/api/connectors`, or a whole path) as the owner, confirming it when it is held: what it answered, and every call to
 * the logger by level, errors first.
 */
async function answerAndLogs(
  verb: Verb,
  at: string,
  body?: object,
  headers: Record<string, string> = {}
) {
  const names = ['error', 'fatal', 'warn', 'log', 'info', 'success', 'debug', 'trace'] as const;
  const levels = names.map((level) => vi.spyOn(logger, level));
  const path = at.startsWith('/api/') ? at : `/api/connectors${at}`;
  const call = owner.call(verb, path).set(headers);
  const res = await (body ? call.send(body) : call);
  const logs = () => levels.map((spy) => spy.mock.calls);
  if (res.status !== 428) return { status: res.status, body: res.body, logs: logs() };
  const confirmed = (await owner.confirm(res.body.heldActionId)).body;
  return { status: confirmed.status, body: confirmed.result, logs: logs() };
}

describe('a connection request whose service fails', () => {
  beforeAll(async () => {
    const now = new Date();
    const key = await defaultKeyHasher('made-up-program-key');
    owner
      .db()
      .insert(apikey)
      .values({ id: 'key-a', referenceId: 'user-a', key, createdAt: now, updatedAt: now })
      .run();
    initConnectorSpending({
      store: { limit: fail, price: fail, prices: fail },
      outsider: () => false,
    } as unknown as ConnectorSpendingPort);
  });
  afterAll(() => initConnectorSpending(undefined));
  afterEach(() => vi.restoreAllMocks());

  it.each<[string, Verb, string, object?]>([
    ['list_catalog', 'get', '/catalog'],
    ['disconnect_impact', 'get', `${ACCOUNT}/disconnect-impact`],
    ['rename_connection', 'patch', ACCOUNT, { label: 'Northwind mail' }],
    ['remove_connection', 'delete', `${ACCOUNT}/listing`],
    ['get_sign_in', 'get', '/authentication-flows/flow-a'],
    ['list_connections', 'get', '/connections'],
    ['get_connection', 'get', ACCOUNT],
    ['disconnect_connection', 'delete', ACCOUNT],
    ['pause_connection', 'post', `${ACCOUNT}/pause`],
    ['list_every_agent_grants', 'get', '/every-agent-grants'],
    ['list_agent_connections', 'get', '/agents/agent-a/connections'],
    ['list_session_connections', 'get', '/sessions/session-a/connections'],
    ['list_app_actions', 'get', '/apps/gmail/actions?providerInstanceId=provider-a'],
    ['set_chat_connection', 'put', `/sessions/session-a${ACCOUNT}`, { on: true }],
  ])('logs only the door and the error’s class for %s', async (door, verb, at, body) => {
    const { status, body: answer, logs } = await answerAndLogs(verb, at, body);
    expect(status).toBe(500);
    expect(answer).toEqual(APP_FAILED);
    expect(logs[0]).toEqual([[LINE, { id: `connectors.${door}`, error: 'TypeError' }]]);
    expect(inspect(logs, { depth: null })).not.toContain('made-up');
  });

  it.each<[string, Verb, string, Record<string, string>?, object?]>([
    ['save_provider_key', 'put', '/providers/composio/credential', {}, { secret: 'made-up-key' }],
    ['remove_provider_key', 'delete', '/providers/composio/credential'],
    ['get_program_review', 'get', '/program/reviews/review-a', PROGRAM],
    ['list_accessible_connections', 'get', '/accessible?agentId=agent-a', PROGRAM],
    [
      'list_accessible_operations',
      'get',
      '/accessible/connection-a/operations?agentId=agent-a',
      PROGRAM,
    ],
    ['list_accessible_subscriptions', 'get', '/accessible/subscriptions?agentId=agent-a', PROGRAM],
    ['list_agent_usage', 'get', '/usage/agent?agentId=agent-a', PROGRAM],
  ])(
    'logs only the door and the error’s class, in the server’s words, for %s',
    async (door, verb, at, headers, body) => {
      const { status, body: answer, logs } = await answerAndLogs(verb, at, body, headers);
      expect(status).toBe(500);
      expect(answer).toEqual(failed('DorkOS hit an error. It’s in the server log.'));
      expect(logs[0]).toEqual([[LINE, { id: `connectors.${door}`, error: 'TypeError' }]]);
      expect(inspect(logs, { depth: null })).not.toContain('made-up');
    }
  );

  it.each<[string, Verb, string, object?]>([
    ['get_review', 'get', '/reviews/review-a'],
    ['list_reviews', 'get', '/reviews'],
    ['list_exclusions', 'get', `${ACCOUNT}/exclusions`],
    ['leave_agent_out', 'put', `${ACCOUNT}/exclusions/agent-a`],
    ['let_agent_back_in', 'delete', `${ACCOUNT}/exclusions/agent-a`],
    ['stop_every_agent_share', 'delete', `${ACCOUNT}/every-agent`],
    ['list_agent_requests', 'get', '/agent-requests'],
    ['get_agent_request', 'get', REQUEST],
    ['answer_agent_request', 'post', `${REQUEST}/decision`, { decision: 'denied' }],
    [
      'start_agent_request_sign_in',
      'post',
      `${REQUEST}/authentication-flows`,
      { providerInstanceId: 'provider-a' },
    ],
    ['get_agent_request_sign_in', 'get', `${REQUEST}/authentication-flows/flow-a`],
    [
      'preview_reconciliation',
      'post',
      '/reconciliation/previews',
      { connectionId: 'connection-a' },
    ],
    [
      'apply_reconciliation',
      'post',
      '/reconciliation/revisions',
      { previewId: 'preview-a', grants: [{ agentId: 'agent-a', operationRevisionIds: [] }] },
    ],
    ['list_usage', 'get', '/usage/operator'],
    ['reverse_access_change', 'post', '/access-changes/change-a/reversal'],
    ['list_agent_allowances', 'get', `${ACCOUNT}/agent-allowances`],
    ['allow_agent_writes', 'put', `${ACCOUNT}/agent-allowances/agent-a`, ALLOWANCE],
    ['stop_agent_allowance', 'delete', `${ACCOUNT}/agent-allowances/agent-a`],
    ['list_allowance_teams', 'get', `${ACCOUNT}/agent-allowances/agent-a/teams`],
    ['pull_request_states', 'get', '/pull-request-states?refs=example-org%2Fnorthwind%2342'],
    ['list_owner_access_changes', 'get', '/access-changes'],
    ['get_owner_access_change', 'get', '/access-changes/change-a'],
    ['get_writes_back', 'get', `${ACCOUNT}/writes-back`],
    ['set_writes_back', 'put', `${ACCOUNT}/writes-back`, { writesBackUnasked: false }],
    ['request_review', 'post', '/reviews', REVIEW],
    ['cancel_held_action', 'delete', '/holds/hold-a'],
    ['list_mini_app_access', 'get', '/mini-app-access'],
    ['revoke_mini_app_access', 'delete', '/mini-app-access/approval-a'],
    ['get_spending', 'get', '/spending'],
    ['set_spending_limit', 'put', '/spending/limit', { limit: '40000000' }],
    ['set_spending_price', 'put', '/spending/prices/gmail', { price: '300000' }],
    ['list_providers', 'get', '/providers'],
  ])('hands the mount a fixed sentence for %s', async (door, verb, at, body) => {
    const id = `connectors.${door}`;
    const { status, body: answer, logs } = await answerAndLogs(verb, at, body);
    expect(status).toBe(500);
    expect(answer).toEqual(ACTION_FAILED);
    expect(logs[0]).toEqual(fixedSentenceLines(id));
    expect(inspect(logs, { depth: null })).not.toContain('made-up');
  });

  it.each<[string, string, () => unknown]>([
    [
      'list_connections',
      '/connections',
      () => {
        vi.spyOn(deps.signIns, 'refreshOnDemand').mockReturnValue(undefined as never);
        return vi.spyOn(deps.query, 'listConnections').mockReturnValue([ROW] as never);
      },
    ],
    [
      'list_every_agent_grants',
      '/every-agent-grants',
      () =>
        vi.spyOn(deps.query, 'everyAgentGrants').mockReturnValue({ connections: [ROW] } as never),
    ],
    [
      'list_agent_connections',
      '/agents/agent-a/connections',
      () =>
        vi.spyOn(deps.query, 'agentConnections').mockReturnValue({ connections: [ROW] } as never),
    ],
    [
      'list_session_connections',
      '/sessions/session-a/connections',
      () =>
        vi.spyOn(deps.query, 'sessionConnections').mockReturnValue({ connections: [ROW] } as never),
    ],
    [
      'list_agent_requests',
      '/agent-requests',
      () => vi.spyOn(deps.agentRequests, 'listForOwner').mockReturnValue([ROW] as never),
    ],
  ])('hands the mount a fixed sentence when %s fails building its page', async (door, at, read) => {
    read();
    const { status, body: answer, logs } = await answerAndLogs('get', at);
    expect(status).toBe(500);
    expect(answer).toEqual(ACTION_FAILED);
    expect(logs[0]).toEqual(fixedSentenceLines(`connectors.${door}`));
    expect(inspect(logs, { depth: null })).not.toContain('made-up');
  });

  it.each(agentShellDomain.capabilities.map((door) => [door.id, door] as const))(
    'hands the mount a fixed sentence for %s',
    async (id, door) => {
      const error = vi.spyOn(logger, 'error');
      const agentPath = '/made-up/agents/wren';
      const principal = createServerPrincipal({
        kind: 'runtime',
        owner: OWNER,
        canonicalSessionId: 'chat-a',
        agentId: 'agent-a',
        agentPath,
      } as Parameters<typeof createServerPrincipal>[0]);
      const shell = {
        registry: { get: () => door, invoke: fail },
        agentShellPrincipals: { forChat: async () => principal },
        chatTurnDeps: { resolveChat: (chat: string) => chat, liveRun: () => ({}) },
      } as unknown as CapabilityDeps;
      const context = { chatTurn: { chatId: 'chat-a', agentPath } } as unknown as Parameters<
        typeof door.invoke
      >[2];
      await expect(door.invoke(shell, {}, context)).rejects.toEqual(
        new Error('A connection service failed.')
      );
      expect(error.mock.calls).toEqual([[LINE, { id, error: 'TypeError' }]]);
    }
  );

  it.each<[string, Verb, string, object?]>([
    ['/catalog/logos/:serviceSlug', 'get', '/catalog/logos/gmail'],
    [
      '/connections',
      'post',
      '/connections',
      { providerInstanceId: 'provider-a', toolkit: 'gmail', idempotencyKey: 'key-a' },
    ],
    [
      '/connections/:connectionId/reconnect',
      'post',
      `${ACCOUNT}/reconnect`,
      { idempotencyKey: 'key-a' },
    ],
    ['/connections/:connectionId/resume', 'post', `${ACCOUNT}/resume`],
  ])(
    'logs only the route’s pattern and the error’s class for %s',
    async (route, verb, at, body) => {
      const { status, body: answer, logs } = await answerAndLogs(verb, at, body);
      expect(status).toBe(500);
      expect(answer).toEqual(APP_FAILED);
      expect(logs[0]).toEqual([
        [
          LINE,
          { method: verb.toUpperCase(), route: `/api/connectors${route}`, error: 'TypeError' },
        ],
      ]);
      expect(inspect(logs, { depth: null })).not.toContain('made-up');
    }
  );

  it.each<[string, Verb, string, object?, Record<string, string>?]>([
    [
      '/reviews/:reviewRequestId/decision',
      'post',
      '/reviews/review-a/decision',
      { decision: 'denied' },
    ],
    [
      '/mini-app-access/page',
      'get',
      '/mini-app-access/page?extension=board&service=linear',
      undefined,
      PAGE_LOAD,
    ],
  ])('hands the server a fixed sentence for %s', async (route, verb, at, body, headers) => {
    const { status, body: answer, logs } = await answerAndLogs(verb, at, body, headers);
    expect(status).toBe(500);
    expect(answer).toEqual(failed('DorkOS hit an error. It’s in the server log.'));
    const method = verb.toUpperCase();
    expect(logs[0]).toEqual([
      [LINE, { method, route: `/api/connectors${route}`, error: 'TypeError' }],
      ['[DorkOS Error]', 'A connection service failed.', expect.objectContaining({ method })],
    ]);
    expect(inspect(logs, { depth: null })).not.toContain('made-up');
  });

  it.each(['/executions', '/cli/executions'])(
    'logs only the route’s pattern and the error’s class for a program’s run on %s',
    async (at) => {
      const { status, body: answer, logs } = await answerAndLogs('post', at, RUN, PROGRAM);
      expect(status).toBe(500);
      expect(answer).toEqual(failed('DorkOS couldn’t run that service call. Try again.'));
      const route = `/api/connectors${at}`;
      expect(logs[0]).toEqual([[LINE, { method: 'POST', route, error: 'TypeError' }]]);
      expect(inspect(logs, { depth: null })).not.toContain('made-up');
    }
  );

  it.each<[string, object]>([
    ['connector.list_toolkits', {}],
    ['connector.recommend', { intent: 'let the team know' }],
    ['connectors.cancel_held_action', { holdId: 'hold-a' }],
  ])(
    'hands the mount a fixed sentence for the tool %s, and the agent its own',
    async (id, input) => {
      const { status, body, logs } = await answerAndLogs(
        'post',
        `/api/capabilities/${id}/invoke`,
        input
      );
      expect(status).toBe(500);
      expect(body).toEqual(ACTION_FAILED);
      expect(logs[0]).toEqual(fixedSentenceLines(id));
      expect(inspect(logs, { depth: null })).not.toContain('made-up');
      // Off HTTP, the tool's answer is the error it always was.
      await expect(tools.invoke(id, input)).rejects.toThrow('made-up-message-words');
    }
  );
});
