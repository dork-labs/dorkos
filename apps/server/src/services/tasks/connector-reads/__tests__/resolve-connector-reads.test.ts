/**
 * DOR-4832: what a schedule's `connector-reads` request resolves to for its owner, and that an
 * approval stays pinned to the revision a person saw. Made-up accounts and ids.
 */
import { describe, expect, it } from 'vitest';
import { resolveConnectorReads, type ConnectorReadDeps } from '../resolve-connector-reads.js';

const LIST = 'linear:LINEAR_LIST_LINEAR_ISSUES';
const OWNER = () => ({ kind: 'local_install', installationId: 'install-1' }) as never;

function op(id: string, version: string, slug = 'LINEAR_LIST_LINEAR_ISSUES') {
  return {
    operationRevisionId: id,
    operationSlug: slug,
    toolkitVersion: version,
    capabilityClassification: 'read',
  };
}

/** An agent's Linear accounts, each with the given granted revisions. */
function access(
  accounts: { id: string; ops: ReturnType<typeof op>[] }[]
): ConnectorReadDeps['access'] {
  return {
    listConnections: async () => ({
      connections: accounts.map((a) => ({
        connectionId: a.id,
        toolkit: 'linear',
        label: `Northwind ${a.id}`,
        status: 'active',
      })),
    }),
    listOperations: async (_owner, _agent, connectionId) => ({
      operations: accounts.find((a) => a.id === connectionId)?.ops ?? [],
    }),
  };
}

const resolve = (
  deps: ConnectorReadDeps['access'],
  approved?: { connectionId: string; operationRevisionId: string },
  agentId: string | null = 'agent-1'
) =>
  resolveConnectorReads(
    { access: deps, owner: OWNER },
    {
      agentId,
      requestedConnectorReads: [LIST],
      ...(approved
        ? {
            approvedConnectorReads: [{ request: LIST, agentId: agentId ?? 'none', ...approved }],
          }
        : {}),
    }
  ).then((reads) => reads[0]);

describe('resolving a connector read request', () => {
  it('keeps an approval on the revision the person saw, though a newer one is granted', async () => {
    const read = await resolve(
      access([{ id: 'conn-1', ops: [op('rev-old', '20261101_00'), op('rev-new', '20261211_00')] }]),
      { connectionId: 'conn-1', operationRevisionId: 'rev-old' }
    );
    expect(read).toMatchObject({ status: 'approved', operationRevisionId: 'rev-old' });
  });

  it('shows an approval whose revision is gone as stale, offering the newest', async () => {
    const read = await resolve(access([{ id: 'conn-1', ops: [op('rev-new', '20261211_00')] }]), {
      connectionId: 'conn-1',
      operationRevisionId: 'rev-old',
    });
    expect(read).toMatchObject({ status: 'stale', operationRevisionId: 'rev-new' });
  });

  it('ignores an approval made for another agent', async () => {
    const read = await resolveConnectorReads(
      { access: access([{ id: 'conn-1', ops: [op('rev-old', '1')] }]), owner: OWNER },
      {
        agentId: 'agent-1',
        requestedConnectorReads: [LIST],
        approvedConnectorReads: [
          {
            request: LIST,
            connectionId: 'conn-1',
            operationRevisionId: 'rev-old',
            agentId: 'agent-2',
          },
        ],
      }
    ).then((reads) => reads[0]);
    expect(read).toMatchObject({ status: 'ready' });
  });

  it('says connected apps are unavailable when they are off or the listing fails', async () => {
    const off = await resolveConnectorReads(undefined, {
      agentId: 'agent-1',
      requestedConnectorReads: [LIST],
    });
    expect(off[0]).toMatchObject({ status: 'refused', reason: 'unavailable' });
    const failing = {
      listConnections: async () => {
        throw new Error('listing failed');
      },
      listOperations: async () => ({ operations: [] }),
    };
    const read = await resolve(failing);
    expect(read).toMatchObject({ status: 'refused', reason: 'unavailable' });
  });

  it.each([
    ['no_agent', access([{ id: 'conn-1', ops: [op('rev', '1')] }]), null],
    ['no_connection', access([]), 'agent-1'],
    [
      'several_connections',
      access([
        { id: 'conn-1', ops: [op('rev-a', '1')] },
        { id: 'conn-2', ops: [op('rev-b', '1')] },
      ]),
      'agent-1',
    ],
    [
      'not_granted',
      access([{ id: 'conn-1', ops: [op('rev', '1', 'LINEAR_GET_LINEAR_ISSUE')] }]),
      'agent-1',
    ],
  ] as const)('refuses with %s', async (reason, deps, agentId) => {
    const read = await resolve(deps, undefined, agentId);
    expect(read).toMatchObject({ status: 'refused', reason });
    expect(read).not.toHaveProperty('operationRevisionId');
  });
});
