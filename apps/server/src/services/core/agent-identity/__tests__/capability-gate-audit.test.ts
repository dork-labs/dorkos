/**
 * What the Activity feed says about a call nobody was asked about
 * (spec `agent-permissions` D6).
 *
 * This is the answer to the question an Always allow creates: what did my agent
 * do while I was not being asked? A stretch in which DorkOS goes quiet must not
 * also be one in which it goes blind, so the gate writes one
 * `capability.auto_approved` line every time an action-level Allowed lets a
 * destructive call through.
 *
 * ## Where the line comes from, and why that placement matters
 *
 * It is written by the GATE's observer, not the registry's attribution observer,
 * so a caller that reaches the gate without `registry.invoke` is covered too.
 *
 * The cost of that choice is stated here rather than left to be discovered: on a
 * registry-borne surface an auto-approved destructive call produces TWO rows, and
 * the last case in this file asserts both. They say different things — "you were not
 * asked about this" and "it ran" (or "it failed") — and the second is the only one
 * that can report a failure, because the gate decides before the work starts.
 *
 * @vitest-environment node
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { z } from 'zod';
import { createTestDb } from '@dorkos/test-utils/db';
import { activityEvents, type Db } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';

import { ActivityService } from '../../../record/activity/activity-service.js';
import {
  composeRegistry,
  defineCapability,
  initCapabilityTierGate,
  initPermissionGate,
  resetCapabilityTierGate,
  resetPermissionGate,
  type CallPermission,
  type CapabilityDeps,
  type CapabilityRegistry,
} from '../../capabilities/index.js';
import { enforceCapabilityTier } from '../../capabilities/tier-enforcement.js';
import { buildCaller, type CallerFacts } from '../../capabilities/context/caller.js';
import { gateViewOf } from '../../capabilities/declarations/gate-action.js';
import { meshAgentToolsDomain } from '../../../mesh/agent-tools/mesh-agent-capabilities.js';
import { ApprovalService } from '../../approvals/index.js';
import { eventFanOut } from '../../event-fan-out.js';
import { createCapabilityAttributionObserver } from '../capability-attribution.js';
import { createCapabilityGateAuditObserver } from '../capability-gate-audit.js';
import type { AgentIdentity } from '../agent-identity-service.js';

const IDENTITY: AgentIdentity = {
  agentPath: '/projects/researcher',
  displayName: 'Researcher',
  createdAt: new Date().toISOString(),
};

/** The destructive capability every case reaches for. */
const DESTROY = defineCapability({
  id: 'demo.destroy',
  title: 'Destroy a thing',
  description: 'Cannot be undone.',
  tier: 'destructive',
  area: 'rooms',
  input: z.object({}),
  output: z.object({ ok: z.boolean() }),
  surfaces: {},
  invoke: async () => ({ ok: true }),
});

/** An action-level Allowed (an Always allow), as the gate receives it. */
const ALWAYS_ALLOWED: CallPermission = {
  area: 'rooms',
  state: 'allowed',
  source: 'agent-action',
  layer: 'agent',
};

describe('the gate records a call an action-level Allowed let through', () => {
  let db: Db;
  let activity: ActivityService;
  let approvals: ApprovalService;

  /** Activity writes are fire-and-forget; let the microtask queue drain. */
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  beforeEach(() => {
    db = createTestDb();
    activity = new ActivityService(db);
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    approvals = new ApprovalService(db);
    initCapabilityTierGate({
      approvals,
      onAttempt: createCapabilityGateAuditObserver(activity),
    });
  });

  afterEach(() => {
    resetCapabilityTierGate();
    resetPermissionGate();
    vi.restoreAllMocks();
  });

  /** Set the destructive capability to Allowed for the agent, as an Always allow would. */
  function permit() {
    initPermissionGate({
      readConfig: () => ({ preset: 'full', defaults: { areas: {}, actions: {} } }),
      readAgentPermissions: async () => ({ actions: { [DESTROY.id]: 'allowed' } }),
    });
  }

  /** Reach the gate the way the hand-registered MCP tools do: directly. */
  function gateDirectly(permission: CallPermission | null = ALWAYS_ALLOWED) {
    return enforceCapabilityTier({
      permission,
      action: DESTROY,
      input: {},
      identity: IDENTITY,
      retryChannel: 'mcp-argument',
    });
  }

  it('writes one auto_approved row naming the agent, the action, and the permission', async () => {
    expect(gateDirectly().outcome).toBe('allowed');
    await flush();

    const rows = db.select().from(activityEvents).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorType: 'agent',
      actorId: '/projects/researcher',
      actorLabel: 'Researcher',
      category: 'agent',
      eventType: 'capability.auto_approved',
      resourceType: 'capability',
      resourceId: 'demo.destroy',
      resourceLabel: 'Destroy a thing',
      summary: 'Researcher ran Destroy a thing because its permission is set to Allowed',
    });
    expect(JSON.parse(rows[0].metadata!)).toEqual({
      capabilityId: 'demo.destroy',
      tier: 'destructive',
      via: 'permission',
      source: 'agent-action',
      permission: { state: 'allowed', source: 'agent-action' },
    });
  });

  it('names the app action a connected-app row allowed, a change too', async () => {
    enforceCapabilityTier({
      permission: { ...ALWAYS_ALLOWED, area: 'connections', appRowAllows: true },
      action: { id: 'connectors.execute_write', title: 'Run', tier: 'act', area: 'connections' },
      input: { arguments: { title: 'A private title' } },
      identity: IDENTITY,
      retryChannel: 'mcp-argument',
      serviceAction: {
        serviceName: 'Notes',
        actionName: 'Create page',
        accountLabel: 'Home',
      } as never,
    });
    await flush();
    const [row] = db.select().from(activityEvents).all();
    expect(row!.summary).toBe(
      'Researcher ran “Create page” in Notes because its permission is set to Allowed'
    );
    expect(JSON.parse(row!.metadata!)).toMatchObject({ appAction: 'Create page', account: 'Home' });
    expect(JSON.stringify(row)).not.toContain('private title');
  });

  it('names a moved tool by its old name, as the hand gate did', async () => {
    // The reason the line lives at the gate: an approved `mesh_unregister` used to leave a
    // "waiting for approval" line and then silence about the deletion itself. It is a
    // capability gated by that name now (C9b), and the gate decides its gate view.
    // The REAL declaration, not a hand-built literal. A literal would keep this test green
    // if `mesh_unregister` were demoted to `act` tomorrow — the tool would stop being
    // gated at all and the claim in this test's name would quietly stop being true.
    const action = gateViewOf(
      meshAgentToolsDomain.capabilities.find((c) => c.gateActionId === 'mesh_unregister')!
    );
    expect(action.tier, 'this case only says anything while the tool is gated').toBe('destructive');

    const decision = enforceCapabilityTier({
      permission: { ...ALWAYS_ALLOWED, area: 'agents' },
      action,
      input: { agentId: 'agent_01' },
      identity: IDENTITY,
      retryChannel: 'mcp-argument',
    });
    await flush();

    expect(decision.outcome).toBe('allowed');
    const rows = db.select().from(activityEvents).all();
    expect(rows.map((r) => r.eventType)).toEqual(['capability.auto_approved']);
    expect(rows[0].resourceId).toBe('mesh_unregister');
    expect(rows[0].resourceLabel).toBe(action.title);
  });

  it('writes nothing extra when the same call has to ask a person', async () => {
    expect(gateDirectly(null).outcome).toBe('approval_required');
    await flush();

    const rows = db.select().from(activityEvents).all();
    expect(rows.map((r) => r.eventType)).toEqual(['capability.approval_required']);
  });

  /** The metadata of every row the Activity feed holds, oldest first. */
  function metadataOfRows() {
    return db
      .select()
      .from(activityEvents)
      .all()
      .map((row) => ({ eventType: row.eventType, ...JSON.parse(row.metadata!) }));
  }

  it('records the approval id on the row for a fresh ask and for a refusal (DOR-5727)', async () => {
    const asked = gateDirectly(null);
    if (asked.outcome !== 'approval_required') throw new Error('expected an ask');
    const { approvalId, approvalToken } = asked.payload;

    // The same token for a different call: refused by name, with its own fresh approval.
    const other = enforceCapabilityTier({
      permission: null,
      action: DESTROY,
      input: { other: true },
      identity: IDENTITY,
      retryChannel: 'mcp-argument',
      approvalToken,
    });
    if (other.outcome !== 'approval_required') throw new Error('expected a fresh ask');
    expect(other.payload.reason).toBe('wrong_action');

    // The person says no; the next retry of the first call is a denial that names its approval.
    approvals.deny(approvalId, 'no');
    const denied = enforceCapabilityTier({
      permission: null,
      action: DESTROY,
      input: {},
      identity: IDENTITY,
      retryChannel: 'mcp-argument',
      approvalToken,
    });
    expect(denied.outcome).toBe('denied');
    await flush();

    expect(metadataOfRows()).toMatchObject([
      { eventType: 'capability.approval_required', reason: 'no_approval', approvalId },
      {
        eventType: 'capability.approval_required',
        reason: 'wrong_action',
        approvalId: other.payload.approvalId,
      },
      { eventType: 'capability.denied', reason: 'operator_denied', approvalId },
    ]);
  });

  it('says the person was not asked AND says the call ran, on a registry surface', async () => {
    // Both observers wired, which is the production shape for anything reachable
    // through `registry.invoke`. Two rows, deliberately: only the gate knows nobody
    // was asked, and only the attribution observer can report the outcome.
    const deps: CapabilityDeps = { logger: noopLogger };
    const registry: CapabilityRegistry = composeRegistry(
      [{ name: 'demo', capabilities: [DESTROY] }],
      deps,
      createCapabilityAttributionObserver(activity)
    );
    permit();

    await registry.invoke(DESTROY.id, {}, { identity: IDENTITY });
    await flush();

    const rows = db.select().from(activityEvents).all();
    expect(rows.map((r) => r.eventType)).toEqual([
      'capability.auto_approved',
      'capability.invoked',
    ]);
    // The invocation row names the permission rather than an approval id, so the two
    // proofs of consent stay distinguishable in the feed.
    expect(JSON.parse(rows[1].metadata!)).toMatchObject({
      capabilityId: 'demo.destroy',
      tier: 'destructive',
      permissionSource: 'agent-action',
    });
  });

  describe('a refused call names who tried', () => {
    const KEY = { userId: 'acct-maya', credential: 'api-key', credentialId: 'key-1' } as const;

    /** The one row a Blocked call leaves, from a caller the door built. */
    async function refusedRow(facts: Partial<CallerFacts> | undefined, context: object = {}) {
      initPermissionGate({
        readConfig: () => ({
          preset: 'full',
          defaults: { areas: { rooms: 'blocked' }, actions: {} },
        }),
        readAgentPermissions: async () => undefined,
      });
      const callerPass =
        facts &&
        buildCaller({ headers: {}, ...facts } as never, {
          isPerson: () => true,
          ownerAccountId: () => null,
          agentIdAt: () => undefined,
        });
      const registry = composeRegistry([{ name: 'demo', capabilities: [DESTROY] }], {
        logger: noopLogger,
      });
      await expect(
        registry.invoke(DESTROY.id, {}, { ...context, ...(callerPass ? { callerPass } : {}) })
      ).rejects.toThrow();
      await flush();
      const rows = db.select().from(activityEvents).all();
      expect(rows).toHaveLength(1);
      return rows[0];
    }

    it('is someone on this computer when no login is set up, never a proven person', async () => {
      expect(await refusedRow({})).toMatchObject({
        actorType: 'system',
        actorId: null,
        actorLabel: 'Someone on this computer',
        eventType: 'capability.denied',
        summary: 'Someone on this computer was not allowed to run Destroy a thing',
      });
    });

    it('is the signed-in account when login is on', async () => {
      expect(await refusedRow({}, { userId: 'acct-maya' })).toMatchObject({
        actorType: 'user',
        actorId: 'acct-maya',
        // No audit trail runs here to read their name from.
        actorLabel: 'a signed-in person',
      });
    });

    it.each([
      ['a program holding the person’s key', { user: KEY }, { userId: 'acct-maya' }],
      ['an agent token DorkOS can’t resolve', { headers: { 'x-dorkos-agent': 'gone' } }, {}],
      ['a session call with no agent', undefined, { mcpServer: 'in-session' }],
    ])('is never a person for %s', async (_, facts, context) => {
      expect(await refusedRow(facts, context)).toMatchObject({
        actorType: 'system',
        actorLabel: 'Unidentified caller',
      });
    });
  });
});
