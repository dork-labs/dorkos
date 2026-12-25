/**
 * What the owner's connection doors log when a service fails for no known reason: the door and
 * the error's class, never the words a connected service put in the error.
 */
import { inspect } from 'node:util';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../env.js';
import type { ApiEnv } from '../../http/api-chain.js';
import { logger } from '../../lib/logger.js';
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
  },
  lifecycle: { rename: fail, remove: fail, pause: fail, disconnect: fail },
  signIns: { refreshOnDemand: fail },
  authentication: { poll: fail },
  actions: { list: fail },
  sessionAccess: { setAccess: fail },
};
const owner = frontDoorStepUpHarness(() => withOwnerDoors(() => new Hono<ApiEnv>(), deps));

const ACCOUNT = '/connections/connection-a';

describe('a connection door whose service fails', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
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
  ] as const)('logs only the door and the error’s class for %s', async (door, verb, at, body?) => {
    const names = ['error', 'fatal', 'warn', 'log', 'info', 'success', 'debug', 'trace'] as const;
    const levels = names.map((level) => vi.spyOn(logger, level));
    const call = owner.call(verb, `/api/connectors${at}`);
    const res = await (body ? call.send(body) : call);
    expect(res.status).toBe(500);
    const logged = levels.map((spy) => spy.mock.calls);
    expect(logged[0]).toEqual([
      ['[Connectors] Connection request failed', { id: `connectors.${door}`, error: 'TypeError' }],
    ]);
    expect(inspect(logged, { depth: null })).not.toContain('made-up');
  });
});
