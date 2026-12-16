/**
 * The wire table inside the home's one gate (spec `space-computer-contract`
 * §5.3, W12): a call from an agent computer is refused by the real registry
 * before anything runs, by the gate name a moved tool keeps (Security S1); a
 * forged proof is refused; a call held for a card stands the gate's own card,
 * and nothing is loosened; and every row such a call writes names the computer.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import type { GatedAction } from '../../tier-enforcement.js';

const { composeCapabilityRegistryForDocs } =
  await import('../../../self-description/dorkos-registry.js');
const { CapabilityGateRefusal } = await import('../../tier-enforcement.js');
const { mintWireComputerProof } = await import('../wire-proof.js');
const { forceWireCard } = await import('../wire-gate.js');
const { agentScope } = await import('../../context/surface.js');
const { invokeCapabilityAsMcpResult } = await import('../../mcp-projection.js');
const { handComputerRecordRule } = await import('../wire-table.js');
const { writesComputerRecord } = await import('../../../../space-computers/record-writes.js');

// As startup does: the computer record's own rule for the table's first row.
handComputerRecordRule(writesComputerRecord);

const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const proof = (ownerLinked: boolean) =>
  mintWireComputerProof({ hostId: HOST, bootId: BOOT, ownerLinked });

/** What the registry threw, as its denial payload. */
async function refusalOf(id: string, wireComputer: unknown) {
  const registry = composeCapabilityRegistryForDocs();
  const thrown: unknown = await registry
    .invoke(id, {}, { wireComputer } as never)
    .catch((error: unknown) => error);
  expect(thrown, id).toBeInstanceOf(CapabilityGateRefusal);
  return (thrown as InstanceType<typeof CapabilityGateRefusal>).decision.payload;
}

describe('the wire table in the gate', () => {
  it.each([
    // A moved tool is refused by its gate name, on either kind of computer.
    ['extensions.create_extension', true],
    ['mesh.register_folder', true],
    // Bucket 2 is refused on a computer someone else linked.
    ['agents.create_agent', false],
    ['tasks.create_task', false],
  ])('refuses %s (owner linked: %s) before anything runs', async (id, ownerLinked) => {
    expect(await refusalOf(id, proof(ownerLinked))).toMatchObject({
      status: 'denied',
      approvable: false,
    });
  });

  it('reaches the gate through the MCP projection every wire call takes', async () => {
    const result = await invokeCapabilityAsMcpResult(
      composeCapabilityRegistryForDocs(),
      'extensions.create_extension',
      {},
      { mcpServer: 'in-session', wireComputer: proof(true) }
    );
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '';
    expect(JSON.parse(text)).toMatchObject({ status: 'denied', approvable: false });
  });

  it('refuses a context naming a computer with a proof the home did not make', async () => {
    const forged = { hostId: HOST, bootId: BOOT, ownerLinked: true };
    expect(await refusalOf('agents.create_agent', forged)).toMatchObject({
      message: 'This call names a computer DorkOS did not prove, so it does not run.',
    });
  });

  it('holds a bucket 2 call for the gate’s own card, and loosens nothing', () => {
    const action = {
      id: 'create_agent',
      title: 'Create an agent',
      tier: 'act' as const,
      area: undefined,
    } as unknown as GatedAction;
    const allowed = {
      area: 'agents',
      state: 'allowed',
      source: 'preset',
      layer: 'default',
    } as const;
    const onWire = { wireComputer: proof(true) };
    expect(forceWireCard({ action, permission: allowed }, onWire).permission?.state).toBe('ask');
    const blocked = { ...allowed, state: 'blocked' } as const;
    expect(forceWireCard({ action, permission: blocked }, onWire).permission?.state).toBe(
      'blocked'
    );
    // No area: the destructive tier, which the tier gate always cards.
    expect(forceWireCard({ action, permission: null }, onWire).action.tier).toBe('destructive');
    // Not over the wire, or decided as local: unchanged.
    expect(forceWireCard({ action, permission: allowed }, {}).permission).toBe(allowed);
    const local = { ...action, id: 'tasks_create' };
    expect(forceWireCard({ action: local, permission: allowed }, onWire).permission).toBe(allowed);
  });

  it('names the computer on every row a call from it writes, and nothing else', () => {
    const capability = { surfaces: {} };
    expect(agentScope({ wireComputer: proof(true) }, capability)).toMatchObject({
      viaComputer: { via: 'computer', hostId: HOST },
    });
    const forged = { hostId: HOST, bootId: BOOT, ownerLinked: true };
    expect(agentScope({ wireComputer: forged } as never, capability)).not.toHaveProperty(
      'viaComputer'
    );
  });
});
