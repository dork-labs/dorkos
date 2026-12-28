/**
 * One call that performs the same action several times (`authorizeCapabilityBatch`): what is
 * decided for each, and when the one card is built.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import type { AgentPermissions } from '@dorkos/shared/permissions';

import { ApprovalService } from '../../approvals/index.js';
import { defineCapability, type CapabilityDefinition } from '../capability-definition.js';
import { composeRegistry, type CapabilityInvocationContext } from '../registry.js';
import { initPermissionGate, resetPermissionGate } from '../permission-enforcement.js';
import {
  authorizeCapabilityBatch,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../tier-enforcement.js';

const probe = defineCapability({
  id: 'probe.install',
  title: 'Install a made-up package',
  description: 'A made-up action.',
  tier: 'act',
  area: 'packages',
  // A made-up package that also changes a schedule, so one input can stand apart. An area
  // reached this way always asks, unless it is Blocked.
  areasForInput: (input) => ((input as { name: string }).name === 'timer' ? ['tasks'] : []),
  input: z.object({ name: z.string() }),
  output: z.unknown(),
  surfaces: { http: { method: 'post', path: '/api/probe' } },
  invoke: async () => ({}),
}) as unknown as CapabilityDefinition;
const described = {
  ...probe,
  id: 'probe.described',
  surfaces: { http: { method: 'post', path: '/api/described' } },
  describeApprovalChange: async () => 'a change',
} as unknown as CapabilityDefinition;
const registry = composeRegistry([{ name: 'probe', capabilities: [probe, described] }], {
  logger: noopLogger,
});

const AGENT = {
  agentPath: '/projects/tender',
  displayName: 'Tender',
  createdAt: new Date().toISOString(),
};
const card = vi.fn(async () => ({
  sentence: 'wants to install 2 made-up packages',
  detail: 'alpha and timer',
  bound: { names: ['alpha', 'timer'] },
}));
const onAttempt = vi.fn();
let areas: AgentPermissions['areas'];
let approvals: ApprovalService;

beforeEach(() => {
  vi.clearAllMocks();
  areas = {};
  approvals = new ApprovalService(createTestDb());
  initCapabilityTierGate({ approvals, onAttempt });
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => ({ areas, actions: {} }),
  });
});
afterEach(() => {
  resetPermissionGate();
  resetCapabilityTierGate();
});

const decide = (context: CapabilityInvocationContext = {}, over = registry, id = probe.id) =>
  authorizeCapabilityBatch(
    over,
    { id, inputs: [{ name: 'alpha' }, { name: 'timer' }], card },
    { identity: AGENT, ...context }
  );

describe('authorizeCapabilityBatch', () => {
  it('lets a batch through unasked only when no part of it asks', async () => {
    areas = { packages: 'allowed' };
    const batch = { id: probe.id, inputs: [{ name: 'alpha' }, { name: 'beta' }], card };
    expect(await authorizeCapabilityBatch(registry, batch, { identity: AGENT })).toMatchObject({
      outcome: 'allowed',
    });
    expect(card).not.toHaveBeenCalled();
  });

  it('asks once about all of it when any part asks, and a yes covers it once', async () => {
    areas = { packages: 'allowed', tasks: 'ask' };
    const asked = await decide();
    if (asked.outcome !== 'approval_required') throw new Error(asked.outcome);
    expect(approvals.listPending()).toMatchObject([
      {
        capabilityId: probe.id,
        summary: '"Tender" wants to install 2 made-up packages',
        detail: 'alpha and timer',
      },
    ]);
    const { approvalId, approvalToken } = asked.payload;
    approvals.grant(approvalId);
    expect(await decide({ approvalToken })).toMatchObject({
      outcome: 'allowed',
      approval: { via: 'approval', approvalId },
    });
    expect(await decide({ approvalToken })).toMatchObject({
      payload: { reason: 'already_used' },
    });
  });

  it('refuses all of it when any part is Blocked, records that, and builds no card', async () => {
    areas = { packages: 'ask', tasks: 'blocked' };
    expect(await decide()).toMatchObject({
      outcome: 'denied',
      payload: { reason: 'permission_blocked' },
    });
    expect(card).not.toHaveBeenCalled();
    expect(approvals.listPending()).toEqual([]);
    expect(onAttempt.mock.calls).toMatchObject([
      [{ identity: AGENT, decision: { outcome: 'denied' } }],
    ]);
  });

  it('asks nobody when the call ended while its card was built', async () => {
    const call = new AbortController();
    card.mockImplementationOnce(async () => {
      call.abort();
      return { sentence: 'made up', detail: 'made up', bound: { names: [] } };
    });
    await expect(decide({ signal: call.signal })).rejects.toThrow(/abort/i);
    expect(approvals.listPending()).toEqual([]);
  });

  it('refuses all of it when a member may not do one part', async () => {
    const refusal = { code: 'NOT_ALLOWED_IN_SPACE', error: 'made up' };
    const strict = {
      ...registry,
      memberGateFor: (_id: string, input: { name: string }) =>
        input.name === 'timer' ? { allowed: false, refusal } : undefined,
    } as unknown as typeof registry;
    areas = { packages: 'ask' };
    expect(await decide({}, strict)).toEqual({ outcome: 'member_refused', payload: refusal });
    expect(card).not.toHaveBeenCalled();
  });

  it('takes no trusted marker, and no action that binds a described change', async () => {
    const trusted = {} as CapabilityInvocationContext['trusted'];
    await expect(decide({ trusted })).rejects.toThrow(/takes no trusted marker/);
    await expect(decide({}, registry, described.id)).rejects.toThrow(/as a batch/);
  });
});
