/** A broken service action stays out of reach of agents already given it (DOR-5833). */
import { afterEach, describe, expect, it } from 'vitest';
import { connections, eq } from '@dorkos/db';
import { ConnectorExecutionTargetSchema } from '@dorkos/shared/connector-schemas';
import type { CapabilityDeps, CapabilityHandlerContext } from '../../../core/capabilities/index.js';
import {
  CONNECTION_ID,
  idOf,
  levelHarness,
  levelIds,
  OWNER,
} from '../../__tests__/helpers/access-levels-harness.js';
import { createServerPrincipal } from '../../principal/server-principal.js';
import { ConnectorAccessQueryService } from '../access-query-service.js';
import { ConnectorExecutionAuthorizationService } from '../authorization-service.js';
import { connectorExecutionDomain } from '../execution-capabilities.js';

const opened: ReturnType<typeof levelHarness>[] = [];
afterEach(() => {
  for (const h of opened.splice(0)) h.db.$client.close();
});

/** An account whose agents already hold both text actions: one by level, one by hand. */
async function setup(toolkit: string) {
  const broken = `${toolkit.toUpperCase()}_INSERT_TEXT_IN_TABLE_CELL`;
  const safe = `${toolkit.toUpperCase()}_INSERT_TEXT_ACTION`;
  const h = levelHarness({ type: 'composio' });
  opened.push(h);
  h.db.update(connections).set({ toolkit }).where(eq(connections.id, CONNECTION_ID)).run();
  h.catalog.splice(
    0,
    h.catalog.length,
    ...[broken, safe].map((slug) => ({ slug, classification: 'write' as const }))
  );
  const snapshot = await h.preview();
  const all = levelIds(snapshot, 'read-write');
  await h.service.apply(OWNER, {
    previewId: snapshot.previewId,
    grants: [
      { agentId: 'writer', operationRevisionIds: all, level: 'read-write' },
      { agentId: 'exact', operationRevisionIds: all },
    ],
  });
  const ownership = { ownsAgent: () => true };
  const authorization = new ConnectorExecutionAuthorizationService(h.db, h.registry, ownership);
  const access = new ConnectorAccessQueryService(h.db, ownership, h.registry, {
    revalidatePrincipal: async () => true,
  });
  const principalOf = (agentId: string) =>
    createServerPrincipal({
      kind: 'runtime',
      owner: OWNER,
      bindingId: `binding-${agentId}`,
      runtime: 'claude-code',
      canonicalSessionId: `chat-${agentId}`,
      agentId,
      agentPath: `/agents/${agentId}`,
      canonicalCwd: `/agents/${agentId}`,
    });
  const run = (agentId: string, slug: string) =>
    authorization.prepare({
      capabilityId: 'connectors.execute_write',
      principal: principalOf(agentId),
      target: ConnectorExecutionTargetSchema.parse({
        connectionId: CONNECTION_ID,
        operationRevisionId: idOf(snapshot, slug),
        arguments: {},
      }),
    });
  const list = async (agentId: string) =>
    (await connectorExecutionDomain.capabilities
      .find((capability) => capability.id === 'connectors.list_granted_operations')!
      .invoke(
        { connectorExecutionDeps: { authorization, access } } as unknown as CapabilityDeps,
        { connectionId: CONNECTION_ID },
        { serverPrincipal: principalOf(agentId) } as CapabilityHandlerContext
      )) as { operations: { operationSlug: string }[]; note: string };
  return { access, broken, list, run, safe };
}

describe.each(['googledocs', 'googlesuper'])('the broken table-cell action in %s', (toolkit) => {
  it.each(['writer', 'exact'])('never runs for %s, and names the safe way', async (agentId) => {
    const { broken, run, safe } = await setup(toolkit);

    await expect(run(agentId, broken)).rejects.toMatchObject({
      payload: {
        code: 'CONNECTOR_ACTION_WITHHELD',
        error: expect.stringContaining(`${safe} with insertion_index set to startIndex + 1`),
      },
    });
    await expect(run(agentId, safe)).resolves.toMatchObject({ agentId });
  });

  it('is left off both lists, and the chat list says the safe way', async () => {
    const { access, list, safe } = await setup(toolkit);

    const chat = await list('writer');
    expect(chat.operations.map((action) => action.operationSlug)).toEqual([safe]);
    expect(chat.note).toContain(`${safe} with insertion_index set to startIndex + 1`);

    const program = await access.listOperations(OWNER, 'writer', CONNECTION_ID);
    expect(program.operations.map((action) => action.operationSlug)).toEqual([safe]);
  });
});
