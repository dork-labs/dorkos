/**
 * What the owner's connection routes log when a service fails for no known reason: the request
 * and the error's class, never the words a connected service put in the error.
 */
import { inspect } from 'node:util';
import { problemBody } from '@dorkos/http-kit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../env.js';
import { logger } from '../../lib/logger.js';
import { createConnectorResourcesRoutes } from '../connector-resources.js';
import { withOwnerDoors } from './connector-owner-doors.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

/** A connected service's error, with its words everywhere an error can hold them. */
const fail = () => {
  const cause = new Error('made-up-cause-words');
  throw Object.assign(new TypeError('made-up-message-words', { cause }), {
    code: 'made-up-service-code',
  });
};

const deps = {
  resolveOwner: () => ({ kind: 'local_install', installationId: 'northwind-install' }) as const,
  loginEnabled: () => true,
  trustedOrigins: () => [`http://localhost:${env.DORKOS_PORT}`],
  isAccountOwner: () => true,
  query: {
    disconnectImpact: fail,
    everyAgentGrants: fail,
    agentConnections: fail,
    sessionConnections: fail,
    catalog: fail,
  },
  logos: { get: fail },
  lifecycle: { rename: fail, remove: fail, pause: fail, disconnect: fail, resume: fail },
  signIns: { refreshOnDemand: fail },
  authentication: { poll: fail, start: fail, reconnect: fail },
  actions: { list: fail },
  sessionAccess: { setAccess: fail },
  reviews: { get: fail, list: fail },
  reconciliation: { preview: fail, apply: fail, revokeEveryAgent: fail },
  exclusions: { list: fail, leaveOut: fail, letBackIn: fail },
  agentRequests: {
    listForOwner: fail,
    getForOwner: fail,
    resolve: fail,
    startAuthentication: fail,
    pollAuthentication: fail,
  },
};
const owner = frontDoorStepUpHarness(() =>
  withOwnerDoors(
    createConnectorResourcesRoutes,
    deps as unknown as Parameters<typeof createConnectorResourcesRoutes>[0]
  )
);

type Verb = 'get' | 'post' | 'put' | 'patch' | 'delete';

const LINE = '[Connectors] Connection request failed';
const ACCOUNT = '/connections/connection-a';
const REQUEST = '/agent-requests/request-a';

/** The whole answer of a request that failed for no known reason. */
const failed = (detail: string) => problemBody('internal_error', { detail });
const APP_FAILED = failed('DorkOS couldn’t finish that for this app. Try again.');

/**
 * Call a route as the owner, confirming it when it is held: what it answered, and every call to
 * the logger by level, errors first.
 */
async function answerAndLogs(verb: Verb, at: string, body?: object) {
  const names = ['error', 'fatal', 'warn', 'log', 'info', 'success', 'debug', 'trace'] as const;
  const levels = names.map((level) => vi.spyOn(logger, level));
  const call = owner.call(verb, `/api/connectors${at}`);
  const res = await (body ? call.send(body) : call);
  const logs = () => levels.map((spy) => spy.mock.calls);
  if (res.status !== 428) return { status: res.status, body: res.body, logs: logs() };
  const confirmed = (await owner.confirm(res.body.heldActionId)).body;
  return { status: confirmed.status, body: confirmed.result, logs: logs() };
}

describe('a connection request whose service fails', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each<[string, Verb, string, object?]>([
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
  ])('hands the mount a fixed sentence for %s', async (door, verb, at, body) => {
    const id = `connectors.${door}`;
    const { status, body: answer, logs } = await answerAndLogs(verb, at, body);
    expect(status).toBe(500);
    expect(answer).toEqual(failed('DorkOS hit an error running that action. Try again.'));
    expect(logs[0]).toEqual([
      [LINE, { id, error: 'TypeError' }],
      ['[capabilities] invoke failed', { id, err: new Error('A connection service failed.') }],
    ]);
    expect(inspect(logs, { depth: null })).not.toContain('made-up');
  });

  it.each<[string, Verb, string, object?]>([
    ['/catalog', 'get', '/catalog'],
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
});
