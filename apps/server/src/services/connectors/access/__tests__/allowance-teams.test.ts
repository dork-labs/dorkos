/**
 * The person's team picker read (DOR-5645): the Linear teams one agent can see, read through the
 * real authorization and the real broker as boot builds it (`createConnectorExecution`), as the
 * owner, under that agent's own Read grant. The app is a fake that answers with made-up teams.
 *
 * Mutants that must turn this file red: the broker accepting any operator principal, the read
 * running without the agent's grant, the Linear-only check dropped, or a team kept that isn't one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  connectionOperationGrants,
  connections,
  connectorOperationRevisions,
  type Db,
} from '@dorkos/db';
import {
  ConnectionIdSchema,
  ConnectorExecutionTargetSchema,
  ConnectorProviderInstanceIdSchema,
} from '@dorkos/shared/connector-schemas';
import { FakeConnectorProvider } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ActivityService } from '../../../record/activity/activity-service.js';
import { ConnectorRegistry } from '../../registry.js';
import { createServerPrincipal } from '../../principal/server-principal.js';
import { mintOwnerReadPrincipal } from '../../principal/owner-read-principals.js';
import { ConnectorExecutionAuthorizationService } from '../../execution/authorization-service.js';
import { createConnectorExecution } from '../../execution/create-execution.js';
import type { ConnectorExecutionBroker } from '../../execution/execution-broker.js';
import { ConnectorUsageStore } from '../../execution/usage-store.js';
import { listAllowanceTeams, teamsIn } from '../allowance-teams.js';

const OWNER = { kind: 'local_install', installationId: 'install-a' } as const;
const OTHER_OWNER = { kind: 'local_install', installationId: 'install-b' } as const;
const NOW = '2026-12-08T12:00:00.000Z';
const TRACKER = ConnectionIdSchema.parse('connection-tracker');
const MAIL = ConnectionIdSchema.parse('connection-mail');
const REV_TEAMS = 'rev-list-teams';
const REV_MAIL = 'rev-mail-list';
const AURORA = '0a1b2c3d-0000-4000-8000-00000000000a';
const BOREALIS = '0a1b2c3d-0000-4000-8000-00000000000b';

/** Made-up Linear teams, with fields the read must drop and one row that isn't a team. */
const APP_ANSWER = {
  teams: {
    nodes: [
      { id: BOREALIS, name: 'Borealis', key: 'BOR', private: true, members: ['someone'] },
      { id: AURORA, name: ' Aurora ', key: 'AUR' },
      { id: 'not-a-team-id', name: 'Planted' },
      { id: AURORA, name: 'Aurora again' },
    ],
  },
};

describe('the teams an agent can see, for the person’s picker (DOR-5645)', () => {
  let db: Db;
  let broker: ConnectorExecutionBroker;
  let authorization: ConnectorExecutionAuthorizationService;
  let providerExecute: ReturnType<typeof vi.spyOn>;
  let answer: unknown;

  function revision(id: string, toolkit: string, slug: string, connectionId: string) {
    db.insert(connectorOperationRevisions)
      .values({
        id,
        providerInstanceId: 'provider-a',
        toolkit,
        operationSlug: slug,
        toolkitVersion: 'v1',
        schemaHash: `sha256:${id}`,
        capabilityClassification: 'read',
        retryPolicy: 'never',
        inputSchemaJson: JSON.stringify({ type: 'object' }),
        discoveredAt: NOW,
      })
      .run();
    db.insert(connectionOperationGrants)
      .values({
        id: `grant-${id}`,
        subjectType: 'agent',
        subjectId: 'agent-wren',
        agentId: 'agent-wren',
        connectionId,
        operationRevisionId: id,
        createdBy: 'operator',
        createdAt: NOW,
      })
      .run();
  }

  beforeEach(() => {
    db = createTestDb();
    answer = { status: 'success', data: APP_ANSWER };
    const provider = new FakeConnectorProvider({
      instanceId: ConnectorProviderInstanceIdSchema.parse('provider-a'),
      type: 'fake',
      custody: 'self-host',
    });
    const registry = new ConnectorRegistry({
      db,
      configuredOwner: { ownerKind: 'local_install', ownerId: OWNER.installationId },
    });
    registry.register(provider, 'material-a');
    for (const [id, toolkit] of [
      [TRACKER, 'linear'],
      [MAIL, 'gmail'],
    ] as const) {
      db.insert(connections)
        .values({
          id,
          providerInstanceId: provider.instanceId,
          externalAccountRef: `external-${toolkit}`,
          toolkit,
          label: 'Work',
          status: 'active',
          lifecycleState: 'connected',
          enabled: true,
          grantReconciliationStatus: 'ready',
          createdAt: NOW,
          updatedAt: NOW,
        })
        .run();
    }
    revision(REV_TEAMS, 'linear', 'LINEAR_LIST_LINEAR_TEAMS', TRACKER);
    revision(REV_MAIL, 'gmail', 'LINEAR_LIST_LINEAR_TEAMS', MAIL);
    // Any owner here "owns" every agent but one, so the other owner is refused by the account's
    // owner check, not the agent's.
    authorization = new ConnectorExecutionAuthorizationService(db, registry, {
      ownsAgent: (_owner, agentId) => agentId !== 'agent-stranger',
    });
    providerExecute = vi.spyOn(provider, 'execute').mockImplementation(async (command) => {
      await command.authorizeDispatch();
      return answer as never;
    });
    // Boot's own broker, so the principal check under test is the one that ships.
    broker = createConnectorExecution({
      authorization,
      usage: new ConnectorUsageStore(db),
      runtimePrincipals: () => undefined,
      programPrincipals: { revalidate: () => false },
      managedExecutionContexts: { bind: () => {} },
      signIns: { markSignInEnded: () => false },
      activity: {
        emit: async () => undefined,
        listByEventTypes: async () => [],
      } as unknown as ActivityService,
    }).broker;
  });

  const deps = () => ({ authorization, broker, db });

  it('lists the teams the agent can see: by name, id, name and key only, each once', async () => {
    const result = await listAllowanceTeams(deps(), OWNER, TRACKER, 'agent-wren');
    expect(result).toEqual({
      connectionId: TRACKER,
      agentId: 'agent-wren',
      available: true,
      teams: [
        { id: AURORA, name: 'Aurora', key: 'AUR' },
        { id: BOREALIS, name: 'Borealis', key: 'BOR' },
      ],
    });
    expect(providerExecute).toHaveBeenCalledTimes(1);
  });

  it('reads nothing for an agent with no Read grant on the teams list', async () => {
    db.delete(connectionOperationGrants).run();
    const result = await listAllowanceTeams(deps(), OWNER, TRACKER, 'agent-wren');
    expect(result).toMatchObject({ available: false, teams: [] });
    expect(providerExecute).not.toHaveBeenCalled();
  });

  it('reads nothing on another owner’s account, or for an agent that isn’t the owner’s', async () => {
    expect(await listAllowanceTeams(deps(), OTHER_OWNER, TRACKER, 'agent-wren')).toMatchObject({
      available: false,
    });
    expect(await listAllowanceTeams(deps(), OWNER, TRACKER, 'agent-stranger')).toMatchObject({
      available: false,
    });
    expect(providerExecute).not.toHaveBeenCalled();
  });

  it('reads nothing on an app other than Linear', async () => {
    expect(await listAllowanceTeams(deps(), OWNER, MAIL, 'agent-wren')).toMatchObject({
      available: false,
    });
    expect(providerExecute).not.toHaveBeenCalled();
  });

  it('says it couldn’t read them when the app fails or answers with no teams', async () => {
    answer = { status: 'failure', error: { code: 'down' } };
    expect(await listAllowanceTeams(deps(), OWNER, TRACKER, 'agent-wren')).toMatchObject({
      available: false,
    });
    answer = { status: 'success', data: { teams: [] } };
    expect(await listAllowanceTeams(deps(), OWNER, TRACKER, 'agent-wren')).toMatchObject({
      available: false,
    });
  });

  // The core change: the broker runs an owner principal only when the teams read minted it.
  it('the broker refuses any other owner principal, and runs the minted one', async () => {
    const target = ConnectorExecutionTargetSchema.parse({
      connectionId: TRACKER,
      operationRevisionId: REV_TEAMS,
      arguments: {},
    });
    const run = async (principal: ReturnType<typeof mintOwnerReadPrincipal>) => {
      const prepared = await authorization.prepare({
        capabilityId: 'connectors.execute_read',
        target,
        principal,
        requestedAgentId: 'agent-wren',
      });
      return broker.execute({
        capabilityId: 'connectors.execute_read',
        target,
        principal,
        authorityBinding: prepared.authorityBinding,
        requestedAgentId: 'agent-wren',
        surface: 'rest',
        signal: new AbortController().signal,
      });
    };
    await expect(
      run(createServerPrincipal({ kind: 'operator', owner: OWNER }))
    ).rejects.toMatchObject({ payload: { code: 'CONNECTOR_PRINCIPAL_CHANGED' } });
    expect(providerExecute).not.toHaveBeenCalled();
    await expect(run(mintOwnerReadPrincipal(OWNER, 'linear-teams'))).resolves.toMatchObject({
      result: { status: 'success' },
    });
    expect(providerExecute).toHaveBeenCalledTimes(1);
  });

  it('the broker refuses a minted owner principal on anything but a read', async () => {
    const principal = mintOwnerReadPrincipal(OWNER, 'linear-teams');
    const target = ConnectorExecutionTargetSchema.parse({
      connectionId: TRACKER,
      operationRevisionId: REV_TEAMS,
      arguments: {},
    });
    const prepared = await authorization.prepare({
      capabilityId: 'connectors.execute_read',
      target,
      principal,
      requestedAgentId: 'agent-wren',
    });
    await expect(
      broker.execute({
        capabilityId: 'connectors.execute_write',
        target,
        principal,
        authorityBinding: prepared.authorityBinding,
        requestedAgentId: 'agent-wren',
        surface: 'rest',
        signal: new AbortController().signal,
      })
    ).rejects.toMatchObject({ payload: { code: 'CONNECTOR_CALLER_UNSUPPORTED' } });
    expect(providerExecute).not.toHaveBeenCalled();
  });
});

describe('teamsIn', () => {
  it('drops control, zero-width, text-direction and tag characters from names and keys', () => {
    expect(
      teamsIn([
        { id: AURORA, name: 'Au\u200Br\u202Eora\u0007\u{E0041}\uFEFF', key: '\u2066AU\u2060R' },
      ])
    ).toEqual([{ id: AURORA, name: 'Aurora', key: 'AUR' }]);
  });

  it('finds the team list at any of a few levels, and keeps only real team ids', () => {
    expect(teamsIn({ data: [{ id: AURORA, name: 'Aurora' }] })).toEqual([
      { id: AURORA, name: 'Aurora', key: null },
    ]);
    expect(teamsIn([{ id: 'ENG', name: 'Engineering' }])).toBeNull();
    expect(teamsIn('Aurora')).toBeNull();
  });

  it('keeps at most 250, and cuts long names', () => {
    const many = Array.from({ length: 300 }, (_, i) => ({
      id: `0a1b2c3d-0000-4000-8000-${String(i).padStart(12, '0')}`,
      name: 'x'.repeat(500),
    }));
    const teams = teamsIn({ teams: many })!;
    expect(teams).toHaveLength(250);
    expect(teams[0]!.name).toHaveLength(200);
  });
});
