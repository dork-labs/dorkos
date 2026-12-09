/**
 * The person's doors over which agents may change a connected app without asking (DOR-5645).
 * Letting an agent skip cards is a raise, so it waits for the owner to confirm it's them, and the
 * hold binds the exact agent, scope and teams. Taking it back is the one-click undo, so it answers
 * at once. Security's condition 1: only the owner, in the app, per agent and per connection.
 *
 * Mutants that must turn this file red: dropping `confirmFirst` from `allow_agent_writes`, or
 * leaving the teams out of what its hold binds.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../env.js';
import { createConnectorManagementRoutes } from '../connector-management.js';
import { withOwnerDoors } from './connector-owner-doors.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';
import {
  resetHeldStepUpsForTests,
  stepUpActionHash,
} from '../../services/core/auth/step-up/step-up-holds.js';
import { requestCodeForHash } from '../../services/core/auth/step-up/request-code.js';
import { ConnectorAgentAllowanceError } from '../../services/connectors/access/agent-allowances.js';

const OWNER = { kind: 'local_install', installationId: 'northwind-install' } as const;
const ORIGIN = `http://localhost:${env.DORKOS_PORT}`;
const DOOR = '/api/connectors/connections/connection-a/agent-allowances/agent-a';
const BODY = { scope: 'linear-issues', teams: ['team-north'] };
const TEAMS = `${DOOR}/teams`;

describe('letting an agent change an app without asking', () => {
  const change = (allowed: boolean) => ({
    connectionId: 'connection-a',
    agentId: 'agent-a',
    scope: 'linear-issues',
    teams: allowed ? ['team-north'] : [],
    allowed,
    changed: true,
  });
  const allowances = {
    list: vi.fn(() => [
      {
        agentId: 'agent-a',
        displayName: 'Ada',
        scope: 'linear-issues',
        teams: ['team-north'],
        createdAt: '2026-12-03T12:00:00.000Z',
      },
    ]),
    allow: vi.fn(async () => change(true)),
    stop: vi.fn(async () => change(false)),
  };
  // The team picker's read reaches the database first; an unknown account reads no teams.
  const teamLookup = vi.fn(() => undefined);
  const chain = { from: () => chain, where: () => chain, get: teamLookup };
  const teamReads = { db: { select: () => chain }, authorization: {}, broker: {} };
  const owner = frontDoorStepUpHarness(() =>
    withOwnerDoors(createConnectorManagementRoutes, {
      registry: { migrationHealth: () => ({ status: 'ready', migrated: false }) },
      allowances,
      teamReads,
      resolveOwner: () => OWNER,
      loginEnabled: () => true,
      trustedOrigins: () => [ORIGIN],
    } as unknown as Parameters<typeof createConnectorManagementRoutes>[0])
  );
  beforeEach(() => {
    vi.clearAllMocks();
    resetHeldStepUpsForTests();
  });

  it('holds the yes until the owner confirms it’s them, then sets exactly what was asked', async () => {
    const held = await owner.call('put', DOOR, 'own-tunnel').send(BODY);
    expect(held.status).toBe(428);
    expect(allowances.allow).not.toHaveBeenCalled();
    const done = await owner.confirm(held.body.heldActionId, 'own-tunnel');
    expect(done.body).toMatchObject({ ok: true, status: 200 });
    expect(allowances.allow).toHaveBeenCalledOnce();
    expect(allowances.allow).toHaveBeenCalledWith(OWNER, 'connection-a', 'agent-a', BODY);
  });

  it('holds it at this computer too', async () => {
    const held = await owner.call('put', DOOR).send(BODY);
    expect(held.status).toBe(428);
    expect(allowances.allow).not.toHaveBeenCalled();
  });

  it('binds the agent, the scope and the teams into the hold', async () => {
    const held = await owner.call('put', DOOR, 'own-tunnel').send(BODY);
    const bound = {
      op: 'allow-agent-writes',
      connectionId: 'connection-a',
      agentId: 'agent-a',
      ...BODY,
    };
    const hash = stepUpActionHash({
      kind: 'connection.grant',
      target: 'connection-a',
      input: bound,
    });
    expect(held.body.requestCode).toBe(requestCodeForHash(hash));
    const wider = await owner
      .call('put', DOOR, 'own-tunnel')
      .send({ ...BODY, teams: ['team-north', 'team-south'] });
    expect(wider.body.requestCode).not.toBe(held.body.requestCode);
  });

  it('refuses a body with no teams before anything is held', async () => {
    const res = await owner.call('put', DOOR, 'own-tunnel').send({ ...BODY, teams: [] });
    expect(res.status).toBe(400);
    expect(res.body.heldActionId).toBeUndefined();
    expect(allowances.allow).not.toHaveBeenCalled();
  });

  it('takes the yes back at once', async () => {
    const res = await owner.call('delete', DOOR, 'own-tunnel');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ allowed: false, changed: true });
    expect(res.body.heldActionId).toBeUndefined();
    expect(allowances.stop).toHaveBeenCalledWith(OWNER, 'connection-a', 'agent-a', undefined);
  });

  it('lists the agents allowed on one app, a page at a time', async () => {
    const res = await owner.call(
      'get',
      '/api/connectors/connections/connection-a/agent-allowances',
      'own-tunnel'
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      connectionId: 'connection-a',
      allowances: [expect.objectContaining({ agentId: 'agent-a', teams: ['team-north'] })],
      nextCursor: null,
    });
  });

  // Security's condition 1 at the door itself, not only the declarations: an agent, or a caller
  // with a bearer key, is refused before any hold or service call, even beside the owner's cookie.
  // A key the server doesn't know is refused as unknown (401) before the bar is reached.
  it.each([
    ['an agent', 'X-DorkOS-Agent', 'agent-a', 403],
    ['a bearer key', 'Authorization', 'Bearer made-up-key', 401],
  ])(
    'refuses %s on every door, before anything is held or changed',
    async (_who, header, value, status) => {
      const asks = [
        owner.call('put', DOOR, 'own-tunnel').set(header, value).send(BODY),
        owner.call('delete', DOOR, 'own-tunnel').set(header, value),
        owner
          .call('get', '/api/connectors/connections/connection-a/agent-allowances', 'own-tunnel')
          .set(header, value),
        owner.call('get', TEAMS, 'own-tunnel').set(header, value),
      ];
      for (const ask of asks) {
        const res = await ask;
        expect(res.status).toBe(status);
        expect(res.body.heldActionId).toBeUndefined();
      }
      expect(allowances.allow).not.toHaveBeenCalled();
      expect(allowances.stop).not.toHaveBeenCalled();
      expect(allowances.list).not.toHaveBeenCalled();
      expect(teamLookup).not.toHaveBeenCalled();
    }
  );

  it('reads the teams for the owner, and says when there are none to show', async () => {
    const res = await owner.call('get', TEAMS, 'own-tunnel');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      connectionId: 'connection-a',
      agentId: 'agent-a',
      available: false,
      teams: [],
      nextCursor: null,
    });
    expect(teamLookup).toHaveBeenCalledTimes(1);
  });

  // DOR-4977: from the network a yes is never held or given, and taking one back needs the
  // owner's sign-in on a device they let run agents; the harness's network sign-in is not one.
  it('refuses a yes from the network before anything is held', async () => {
    const res = await owner.call('put', DOOR, 'lan').send(BODY);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('not_from_network');
    expect(res.body.heldActionId).toBeUndefined();
    expect(allowances.allow).not.toHaveBeenCalled();
  });

  it('refuses taking a yes back from a network device not let run agents', async () => {
    const res = await owner.call('delete', DOOR, 'lan');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('not_from_network');
    expect(allowances.stop).not.toHaveBeenCalled();
  });

  it('answers an app that can’t take one with its own code and sentence', async () => {
    allowances.stop.mockRejectedValueOnce(
      new ConnectorAgentAllowanceError('app_not_supported', 'no')
    );
    const res = await owner.call('delete', DOOR, 'own-tunnel');
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({
      code: 'app_not_supported',
      detail: 'Agents always ask before changing things in this app.',
    });
  });
});
