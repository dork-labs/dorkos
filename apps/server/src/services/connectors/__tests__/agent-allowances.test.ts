/**
 * A person's yes for one agent on one connected app (DOR-5645), over one real database.
 * Security's conditions pinned here: only Linear takes one (#2), only the owner's own connection
 * and a registered agent (#1), every change is on record with an Activity line, and changing the
 * teams keeps the earlier version (#6).
 *
 * Mutants that must turn this file red: dropping the app check in `allow`, dropping the owner
 * check in `requireConnection`, dropping the agent check, or updating the live row in place.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  connectionAgentAllowances,
  connections,
  createDb,
  eq,
  runMigrations,
  type Db,
} from '@dorkos/db';
import {
  ConnectionIdSchema,
  ConnectorProviderInstanceIdSchema,
} from '@dorkos/shared/connector-schemas';
import type { ConnectorAgentAllowanceRequest } from '@dorkos/shared/connector-agent-allowance-schemas';
import { FakeConnectorProvider } from '@dorkos/test-utils';
import {
  AGENT_ALLOWANCE_CHANGED_EVENT,
  ConnectorAgentAllowanceError,
  ConnectorAgentAllowanceService,
} from '../access/agent-allowances.js';
import { ConnectorRegistry } from '../registry.js';
import type { EveryAgentActivitySink } from '../every-agent-activity.js';

const OWNER = { kind: 'local_install', installationId: 'install-a' } as const;
const OTHER_OWNER = { kind: 'local_install', installationId: 'install-b' } as const;
const NOW = new Date('2026-12-03T12:00:00.000Z');
const LINEAR = ConnectionIdSchema.parse('connection-linear');
const GMAIL = ConnectionIdSchema.parse('connection-gmail');
const AGENTS = [
  { id: 'agent-a', name: 'agent-a', displayName: 'Ada' },
  { id: 'agent-b', name: 'agent-b' },
];
const ISSUES: ConnectorAgentAllowanceRequest = { scope: 'linear-issues', teams: ['team-north'] };

function codeOf(error: unknown): string {
  return (error as { code?: string }).code ?? String(error);
}

describe('a person’s yes for one agent on one connected app (DOR-5645)', () => {
  let db: Db;
  let service: ConnectorAgentAllowanceService;
  let activity: { emit: ReturnType<typeof vi.fn<EveryAgentActivitySink['emit']>> };
  let nextId: number;

  beforeEach(() => {
    activity = { emit: vi.fn<EveryAgentActivitySink['emit']>() };
    db = createDb(':memory:');
    runMigrations(db);
    const provider = new FakeConnectorProvider({
      instanceId: ConnectorProviderInstanceIdSchema.parse('provider-a'),
      type: 'fake',
      custody: 'self-host',
      toolkitVersion: 'v1',
    });
    const registry = new ConnectorRegistry({
      db,
      configuredOwner: { ownerKind: 'local_install', ownerId: OWNER.installationId },
    });
    registry.register(provider, 'material-a');
    for (const [id, toolkit, label] of [
      [LINEAR, 'linear', 'Northwind tracker'],
      [GMAIL, 'gmail', 'Northwind mail'],
    ] as const) {
      db.insert(connections)
        .values({
          id,
          providerInstanceId: provider.instanceId,
          externalAccountRef: `external-${toolkit}`,
          toolkit,
          label,
          status: 'active',
          lifecycleState: 'connected',
          enabled: true,
          grantReconciliationStatus: 'ready',
          createdAt: NOW.toISOString(),
          updatedAt: NOW.toISOString(),
        })
        .run();
    }
    nextId = 0;
    service = new ConnectorAgentAllowanceService({
      db,
      agents: () => AGENTS,
      activity,
      writer: () => ({ actorType: 'user', actorLabel: 'Someone on this computer' }),
      now: () => NOW,
      createId: () => `allowance-${++nextId}`,
    });
  });

  it('allows an agent, lists it, and writes one Activity line', async () => {
    const change = await service.allow(OWNER, LINEAR, 'agent-a', ISSUES);
    expect(change).toEqual({
      connectionId: LINEAR,
      agentId: 'agent-a',
      scope: 'linear-issues',
      teams: ['team-north'],
      allowed: true,
      changed: true,
    });
    expect(service.list(OWNER, LINEAR)).toEqual([
      {
        agentId: 'agent-a',
        displayName: 'Ada',
        scope: 'linear-issues',
        teams: ['team-north'],
        createdAt: NOW.toISOString(),
      },
    ]);
    expect(activity.emit).toHaveBeenCalledOnce();
    expect(activity.emit.mock.calls[0]![0]).toMatchObject({
      category: 'permissions',
      eventType: AGENT_ALLOWANCE_CHANGED_EVENT,
      resourceId: LINEAR,
      metadata: { connectionId: LINEAR, agentId: 'agent-a', allowed: true, teams: ['team-north'] },
    });
  });

  it('changes nothing when set again with the same teams, in any order', async () => {
    await service.allow(OWNER, LINEAR, 'agent-a', { scope: 'linear-issues', teams: ['b', 'a'] });
    const again = await service.allow(OWNER, LINEAR, 'agent-a', {
      scope: 'linear-issues',
      teams: ['a', 'b'],
    });
    expect(again.changed).toBe(false);
    expect(activity.emit).toHaveBeenCalledOnce();
  });

  it('keeps the earlier version on record when the teams change', async () => {
    await service.allow(OWNER, LINEAR, 'agent-a', ISSUES);
    const wider = await service.allow(OWNER, LINEAR, 'agent-a', {
      scope: 'linear-issues',
      teams: ['team-north', 'team-south'],
    });
    expect(wider).toMatchObject({ changed: true, teams: ['team-north', 'team-south'] });
    const rows = db
      .select()
      .from(connectionAgentAllowances)
      .where(eq(connectionAgentAllowances.agentId, 'agent-a'))
      .all();
    expect(rows).toHaveLength(2);
    expect(rows.filter((row) => row.revokedAt === null)).toHaveLength(1);
    expect(service.list(OWNER, LINEAR)[0]!.teams).toEqual(['team-north', 'team-south']);
  });

  it('lifts it, and lifting it again changes nothing', async () => {
    await service.allow(OWNER, LINEAR, 'agent-a', ISSUES);
    const lifted = await service.stop(OWNER, LINEAR, 'agent-a');
    expect(lifted).toMatchObject({ allowed: false, changed: true, teams: [] });
    expect(service.list(OWNER, LINEAR)).toEqual([]);
    expect((await service.stop(OWNER, LINEAR, 'agent-a')).changed).toBe(false);
    expect(activity.emit).toHaveBeenCalledTimes(2);
    expect(activity.emit.mock.calls[1]![0]).toMatchObject({ metadata: { allowed: false } });
  });

  it('lifts one agent’s yes only, leaving the other’s', async () => {
    await service.allow(OWNER, LINEAR, 'agent-a', ISSUES);
    await service.allow(OWNER, LINEAR, 'agent-b', ISSUES);
    await service.stop(OWNER, LINEAR, 'agent-a');
    expect(service.list(OWNER, LINEAR).map((row) => row.agentId)).toEqual(['agent-b']);
  });

  it('refuses an app other than Linear, and records nothing', async () => {
    await expect(service.allow(OWNER, GMAIL, 'agent-a', ISSUES)).rejects.toSatisfy(
      (error) =>
        error instanceof ConnectorAgentAllowanceError && codeOf(error) === 'app_not_supported'
    );
    expect(db.select().from(connectionAgentAllowances).all()).toEqual([]);
    expect(activity.emit).not.toHaveBeenCalled();
  });

  it('refuses another owner’s connection on every door', async () => {
    const refused = (error: unknown) => codeOf(error) === 'connection_not_found';
    await expect(service.allow(OTHER_OWNER, LINEAR, 'agent-a', ISSUES)).rejects.toSatisfy(refused);
    await service.allow(OWNER, LINEAR, 'agent-a', ISSUES);
    expect(() => service.list(OTHER_OWNER, LINEAR)).toThrow(ConnectorAgentAllowanceError);
    await expect(service.stop(OTHER_OWNER, LINEAR, 'agent-a')).rejects.toSatisfy(refused);
    expect(service.list(OWNER, LINEAR)).toHaveLength(1);
  });

  it('refuses an agent this computer doesn’t have', async () => {
    await expect(service.allow(OWNER, LINEAR, 'agent-ghost', ISSUES)).rejects.toSatisfy(
      (error) => codeOf(error) === 'agent_not_found'
    );
    expect(db.select().from(connectionAgentAllowances).all()).toEqual([]);
  });

  it('refuses a removed connection', async () => {
    db.update(connections)
      .set({ removedAt: NOW.toISOString() })
      .where(eq(connections.id, LINEAR))
      .run();
    await expect(service.allow(OWNER, LINEAR, 'agent-a', ISSUES)).rejects.toSatisfy(
      (error) => codeOf(error) === 'connection_not_found'
    );
  });
});
