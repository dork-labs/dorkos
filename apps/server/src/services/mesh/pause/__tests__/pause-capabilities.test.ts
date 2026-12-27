/**
 * `agent.pause` / `agent.resume` through the real registry, tier gate and
 * permission resolver (spec `audit-trail` PR5): the emergency stop never waits
 * on an approval card, under the strictest preset, and a paused agent can never
 * lift its own pause on any surface.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { agents, type Db } from '@dorkos/db';
import { env } from '../../../../env.js';
import { agentComputerRouteRefusal } from '../../../core/agent-computer/agent-writes.js';
import type { AgentPermissions, PermissionPreset } from '@dorkos/shared/permissions';
import { composeRegistry, type CapabilityRegistry } from '../../../core/capabilities/registry.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../core/capabilities/tier-enforcement.js';
import {
  NEVER_ASKS_ACTIONS,
  initPermissionGate,
  resetPermissionGate,
  resolveCallPermission,
} from '../../../core/capabilities/permission-enforcement.js';
import { ApprovalService } from '../../../core/approvals/index.js';
import { eventFanOut } from '../../../core/event-fan-out.js';
import { permissionActions } from '../../../core/permissions/index.js';
import type { AgentIdentity } from '../../../core/agent-identity/agent-identity-service.js';
import { AuditLog } from '../../../record/audit/audit-log.js';
import { AccountIds } from '../../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../../record/audit/audit-trail.js';
import type { AgentPauseService } from '../agent-pause.js';
import { createPauseService } from './pause-service.fixtures.js';
import { agentPauseDomain } from '../pause-capabilities.js';

const SCOUT = { id: '01SCOUTAGENTULID0000000000', home: '/projects/scout' } as const;
const ANA = { id: '01ANAAGENTULID00000000000', home: '/projects/ana' } as const;

const AS_SCOUT: AgentIdentity = {
  agentPath: SCOUT.home,
  displayName: 'Scout',
  createdAt: new Date().toISOString(),
};
const AS_ANA: AgentIdentity = {
  agentPath: ANA.home,
  displayName: 'Ana',
  createdAt: new Date().toISOString(),
};

function seed(db: Db): void {
  const now = new Date().toISOString();
  for (const [agent, name] of [
    [SCOUT, 'scout'],
    [ANA, 'ana'],
  ] as const) {
    db.insert(agents)
      .values({
        id: agent.id,
        name,
        runtime: 'claude-code',
        projectPath: agent.home,
        registeredAt: now,
        updatedAt: now,
      })
      .run();
  }
}

describe('agent.pause and agent.resume (spec audit-trail PR5)', () => {
  let db: Db;
  let pauses: AgentPauseService;
  let registry: CapabilityRegistry;
  let preset: PermissionPreset | null;
  let agentSettings: AgentPermissions | undefined;

  beforeEach(() => {
    db = createTestDb();
    seed(db);
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
    });
    pauses = createPauseService({ db });
    initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
    registry = composeRegistry([agentPauseDomain], {
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      agentPauseDeps: { pauses },
    });
    preset = 'careful';
    agentSettings = { areas: { agents: 'blocked', settings: 'blocked', safety: 'blocked' } };
    initPermissionGate({
      readConfig: () => ({ preset, defaults: { areas: {}, actions: {} } }),
      readAgentPermissions: async () => agentSettings,
      listActions: () => permissionActions(registry),
    });
  });

  afterEach(() => {
    resetCapabilityTierGate();
    resetPermissionGate();
    resetAuditTrail();
    vi.restoreAllMocks();
  });

  it('is act with no area: the tier alone decides', () => {
    for (const id of ['agent.pause', 'agent.resume']) {
      const capability = registry.get(id);
      expect(capability?.tier).toBe('act');
      expect(capability?.area).toBeNull();
      expect(NEVER_ASKS_ACTIONS.has(id)).toBe(true);
    }
  });

  it('never asks for approval under the strictest preset, for an agent caller', async () => {
    const result = await registry.invoke(
      'agent.pause',
      { agentId: ANA.id, reason: 'loop' },
      { identity: AS_SCOUT, retryChannel: 'mcp-argument' }
    );
    expect(result).toMatchObject({ agentId: ANA.id, paused: true, changed: true });
    expect(pauses.isPaused(ANA.id)?.pausedBy).toMatchObject({ accountId: SCOUT.id, kind: 'agent' });
  });

  it('is decided outside every area even if one is declared, or an entry names it', async () => {
    // The carve-out, isolated from the definition: an `act` action in Agents
    // asks under Careful, and these two ids never do.
    preset = 'careful';
    const asked = await resolveCallPermission({
      action: { id: 'agent.other', tier: 'act', area: 'agents' },
      identity: AS_SCOUT,
    });
    expect(asked?.state).toBe('blocked');
    for (const id of NEVER_ASKS_ACTIONS) {
      expect(
        await resolveCallPermission({
          action: { id, tier: 'act', area: 'agents' },
          identity: AS_SCOUT,
        })
      ).toBeNull();
    }
  });

  it('lets another agent resume, and refuses the paused agent resuming itself', async () => {
    await pauses.pause(SCOUT.id, { accountId: 'install:inst-1', kind: 'person', name: 'Owner' });
    await expect(
      registry.invoke(
        'agent.resume',
        { agentId: SCOUT.id },
        { identity: AS_SCOUT, retryChannel: 'mcp-argument' }
      )
    ).rejects.toMatchObject({ payload: { code: 'CANNOT_RESUME_SELF' } });
    expect(pauses.isPaused(SCOUT.id)).toBeDefined();

    const resumed = await registry.invoke(
      'agent.resume',
      { agentId: SCOUT.id },
      { identity: AS_ANA, retryChannel: 'mcp-argument' }
    );
    expect(resumed).toMatchObject({ paused: false, changed: true });
  });

  it('lists the pauses a page at a time, in the service’s order, oldest first', async () => {
    const owner = { accountId: 'install:inst-1', kind: 'person', name: 'Owner' } as const;
    await pauses.pause(SCOUT.id, owner);
    await new Promise((resolve) => setTimeout(resolve, 2));
    await pauses.pause(ANA.id, owner);
    const context = { identity: AS_SCOUT, retryChannel: 'mcp-argument' } as const;
    const first = (await registry.invoke('agent.list_paused', { limit: 1 }, context)) as {
      pauses: { agentId: string }[];
      nextCursor: string | null;
    };
    const cursor = first.nextCursor ?? '';
    const second = (await registry.invoke('agent.list_paused', { limit: 1, cursor }, context)) as {
      pauses: { agentId: string }[];
      nextCursor: string | null;
    };
    const paged = [...first.pauses, ...second.pauses].map((pause) => pause.agentId);
    expect(paged).toEqual(pauses.list().map((pause) => pause.agentId));
    expect(paged).toEqual([SCOUT.id, ANA.id]);
    expect(second.nextCursor).toBeNull();
    await expect(
      registry.invoke('agent.list_paused', { limit: 1, cursor: 'not-ours' }, context)
    ).rejects.toMatchObject({ payload: { code: 'INVALID_CURSOR' } });
  });

  it('refuses a resume from a caller that presented a token nobody could resolve', async () => {
    await pauses.pause(SCOUT.id, { accountId: 'install:inst-1', kind: 'person', name: 'Owner' });
    await expect(
      registry.invoke(
        'agent.resume',
        { agentId: SCOUT.id },
        { agentIdentityPresented: true, retryChannel: 'mcp-argument' }
      )
    ).rejects.toMatchObject({ payload: { code: 'CANNOT_RESUME_SELF' } });
  });

  describe('on an agent computer', () => {
    const startingRole = env.DORKOS_SERVER_ROLE;
    beforeEach(() => {
      env.DORKOS_SERVER_ROLE = 'agent-computer';
    });
    afterEach(() => {
      env.DORKOS_SERVER_ROLE = startingRole;
    });

    it.each(['pause', 'resume'] as const)('leaves %s to the home at both doors', async (verb) => {
      const owner = { accountId: 'install:inst-1', kind: 'person', name: 'Owner' } as const;
      if (verb === 'resume') await pauses.pause(ANA.id, owner);
      await expect(
        registry.invoke(
          `agent.${verb}`,
          { agentId: ANA.id },
          { identity: AS_SCOUT, retryChannel: 'mcp-argument' }
        )
      ).rejects.toMatchObject({
        decision: { payload: { reason: 'permission_blocked', approvable: false } },
      });
      expect(agentComputerRouteRefusal('POST', `/api/agents/${ANA.id}/${verb}`)).not.toBeNull();
      expect(pauses.isPaused(ANA.id) !== undefined).toBe(verb === 'resume');
    });

    it('still applies the home’s own pause and resume, which reach the service', async () => {
      const owner = { accountId: 'install:inst-1', kind: 'person', name: 'Owner' } as const;
      expect(await pauses.pause(ANA.id, owner)).toMatchObject({ paused: true, changed: true });
      expect(pauses.isPaused(ANA.id)).toBeDefined();
      expect(pauses.resume(ANA.id, owner)).toMatchObject({ paused: false, changed: true });
      expect(pauses.isPaused(ANA.id)).toBeUndefined();
    });
  });
});
