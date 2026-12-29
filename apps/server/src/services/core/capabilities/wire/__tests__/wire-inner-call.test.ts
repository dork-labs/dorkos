/**
 * An action asked for through `permissions.request_access` is decided for the computer the ask
 * came from, as the same action called directly is: the real ask, gate and wire table, with the
 * named actions' own declarations and handlers that only say they ran.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import { writesComputerRecord } from '../../../../space-computers/record-writes.js';
import { ApprovalService } from '../../../approvals/index.js';
import { eventFanOut } from '../../../event-fan-out.js';
import { permissionsDomain } from '../../../permissions/permission-capabilities.js';
import { composeCapabilityRegistryForDocs } from '../../../self-description/dorkos-registry.js';
import type { CapabilityDefinition, CapabilityDeps } from '../../capability-definition.js';
import { gateViewOf } from '../../declarations/gate-action.js';
import { capabilityInputObject } from '../../input-projection.js';
import { invokeCapabilityAsMcpResult } from '../../mcp-projection.js';
import { initPermissionGate, resetPermissionGate } from '../../permission-enforcement.js';
import { composeRegistry } from '../../registry.js';
import { initCapabilityTierGate, resetCapabilityTierGate } from '../../tier-enforcement.js';
import { mintWireComputerProof } from '../wire-proof.js';
import { WIRE_BUCKET_2, WIRE_BUCKET_3, handComputerRecordRule } from '../wire-table.js';

// As startup does: the computer record's own rule for the table's first row.
handComputerRecordRule(writesComputerRecord);

const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const PROOF = mintWireComputerProof({
  hostId: HOST,
  bootId: '01KJXYKJYW4N8QGQ5W4GB6YB01',
  ownerLinked: true,
});
const AGENT = { agentPath: '/made-up/scout', displayName: 'Scout', createdAt: '' };
const run = vi.fn(async () => ({ ran: true }));

/** The name the gate and the wire table know an action by. */
const gateName = (capability: CapabilityDefinition): string => gateViewOf(capability).id;

/** The real actions of one bucket an agent can name, each with a handler that says it ran. */
function toolsOf(bucket: ReadonlySet<string>): CapabilityDefinition[] {
  return composeCapabilityRegistryForDocs()
    .capabilities.filter((c) => bucket.has(gateName(c)) && c.surfaces.mcp)
    .map((c) => {
      const fields = Object.keys(capabilityInputObject(c).shape);
      return {
        ...c,
        input: z.object(Object.fromEntries(fields.map((field) => [field, z.any().optional()]))),
        requires: undefined,
        preflight: undefined,
        escalate: undefined,
        describeApprovalSubject: undefined,
        describeApprovalChange: undefined,
        invoke: run,
      } as unknown as CapabilityDefinition;
    });
}

const REFUSED = toolsOf(WIRE_BUCKET_3);
const CARD = toolsOf(WIRE_BUCKET_2).find((c) => gateName(c) === 'create_agent')!;

let approvals: ApprovalService;

beforeEach(() => {
  run.mockClear();
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  approvals = new ApprovalService(createTestDb(), { computerNameOf: () => 'Basement build box' });
  initCapabilityTierGate({ approvals });
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    // Allowed everywhere, so only the computer the ask came from can hold it.
    readAgentPermissions: async () => ({
      areas: {
        agents: 'allowed',
        connections: 'allowed',
        packages: 'allowed',
        permissions: 'allowed',
        safety: 'allowed',
        settings: 'allowed',
      },
    }),
  });
});

afterEach(() => {
  resetCapabilityTierGate();
  resetPermissionGate();
  vi.restoreAllMocks();
});

/** Ask for one action by its tool name, from the linked computer or from this one. */
function askFor(target: CapabilityDefinition, fromComputer: boolean) {
  const deps: CapabilityDeps = { logger: noopLogger };
  const name = target.id.split('.')[0]!;
  const others = permissionsDomain.capabilities.filter((c) => c.id !== target.id);
  const registry = composeRegistry(
    name === 'permissions'
      ? [{ name, capabilities: [...others, target] }]
      : [permissionsDomain, { name, capabilities: [target] }],
    deps
  );
  deps.registry = registry;
  return invokeCapabilityAsMcpResult(
    registry,
    'permissions.request_access',
    { action: target.surfaces.mcp!.toolName, arguments: {}, reason: 'The made-up work needs it.' },
    {
      identity: AGENT,
      agentIdentityPresented: true,
      sessionId: 'made-up-chat',
      mcpServer: 'in-session',
      ...(fromComputer ? { wireComputer: PROOF } : {}),
    }
  );
}

describe('an action asked for through permissions.request_access', () => {
  it('covers every refused action an agent has a tool for', () => {
    const covered = new Set(REFUSED.map(gateName));
    // A browser preset is a person's, and `mesh.update_agent` is the app's own path: no agent has a
    // tool for either.
    expect([...WIRE_BUCKET_3].filter((id) => !covered.has(id))).toEqual([
      'mcp.browser_preset',
      'mesh.update_agent',
    ]);
  });

  it.each(REFUSED.map((c) => [gateName(c), c] as const))(
    '%s is refused from an agent computer, and never runs',
    async (_id, target) => {
      const answer = await askFor(target, true);
      expect(JSON.stringify(answer)).toContain('denied');
      expect(run).not.toHaveBeenCalled();
      expect(approvals.listPending()).toEqual([]);
    }
  );

  it('stands a card that names the computer, for an action that always asks from one', async () => {
    const answer = await askFor(CARD, true);
    expect(JSON.stringify(answer)).toContain('approval_required');
    expect(approvals.listPending()).toEqual([
      expect.objectContaining({ capabilityId: 'create_agent', requestedVia: 'Basement build box' }),
    ]);
    expect(run).not.toHaveBeenCalled();
  });

  it('runs that same action when the ask came from this computer', async () => {
    const answer = await askFor(CARD, false);
    expect(run, JSON.stringify(answer)).toHaveBeenCalledTimes(1);
  });
});
