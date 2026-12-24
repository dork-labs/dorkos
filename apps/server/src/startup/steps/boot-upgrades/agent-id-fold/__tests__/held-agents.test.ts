/**
 * Two of the agent id fold's records disagree (DOR-5632, Security's P2): both
 * agents are held at the default settings, not paused. No agent action gives
 * either more than the defaults: another agent resuming it, a permission or
 * boundary change an agent asked for and a person said yes to, a settings edit
 * through an agent tool, the agent editing its own settings file, or a try at
 * adding a pair. The hold is rebuilt from the audit entries on every start, so
 * a restart lifts nothing.
 *
 * Real database, mesh, permission service, observer, arrival and person-set
 * records, and every tool through the real registry and gates, with a person's
 * yes where a card stands; the files live in a temp folder.
 */
import { startServices } from '../../../../agent-tool-reach/session-start.js';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MeshCore } from '@dorkos/mesh';
import { createTestDb } from '@dorkos/test-utils/db';
import { installAgentIdFold, installRecordedFolds, namesAgent } from '@dorkos/shared/agent-id-fold';
import { readManifest, writeManifest } from '@dorkos/shared/manifest';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import type { AgentPermissions } from '@dorkos/shared/permissions';
import { initBoundary } from '../../../../../lib/boundary.js';
import { INSTANCE_ID_FILENAME } from '../../../../../lib/instance-id.js';
import { ActivityService } from '../../../../../services/record/activity/activity-service.js';
import { AuditLog } from '../../../../../services/record/audit/audit-log.js';
import { AccountIds } from '../../../../../services/record/audit/account-ids.js';
import {
  initAuditTrail,
  resetAuditTrail,
} from '../../../../../services/record/audit/audit-trail.js';
import { ApprovalService } from '../../../../../services/core/approvals/index.js';
import type { AgentIdentity } from '../../../../../services/core/agent-identity/agent-identity-service.js';
import type { AgentToolDeps } from '../../../../../services/core/agent-tool-kit/agent-tool-kit.js';
import {
  CapabilityGateRefusal,
  composeRegistry,
  initCapabilityTierGate,
  initPermissionGate,
  permissionGateSources,
  resetCapabilityTierGate,
  resetPermissionGate,
  type CapabilityDeps,
  type CapabilityRegistry,
} from '../../../../../services/core/capabilities/index.js';
import type { ConfigManager } from '../../../../../services/core/config-manager.js';
import { eventFanOut } from '../../../../../services/core/event-fan-out.js';
import { operatorDomain } from '../../../../../services/core/operator/operator-capabilities.js';
import {
  ArrivalRecord,
  PermissionObserver,
  PersonSetPermissions,
  agentRequestWriter,
  createPermissionService,
  narrowingContext,
  narrowingReader,
  observedPermissionReader,
  permissionActions,
  readAgentPermissionsFromManifest,
} from '../../../../../services/core/permissions/index.js';
import { permissionsDomain } from '../../../../../services/core/permissions/permission-capabilities.js';
import type { AgentPauseService } from '../../../../../services/mesh/pause/agent-pause.js';
import { createPauseService } from '../../../../../services/mesh/pause/__tests__/pause-service.fixtures.js';
import { agentPauseDomain } from '../../../../../services/mesh/pause/pause-capabilities.js';
import { startLevelFacts } from '../../../../../services/conversations/chat-messages/spin-off/facts.js';
import { resolveAgentLaunchLevel } from '../../../../../services/session/resolution/agent-launch-level.js';
import { resolveUnattendedDefaultStop } from '../../../../../services/session/resolution/resolve-session-defaults.js';
import { finishAgentIdFoldOnBoot, foldAgentIdsOnBoot } from '../../fold-agent-ids.js';
import { OLD, insertAgent, recordFold, useFoldWorld, writeJson } from './fold-fixture.js';

const world = useFoldWorld();
const quiet = { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} };

/** Two agents whose records both say they were support-bot. */
const FIRST = '0000000000ABCDEFGHJKMNPQR1';
const SECOND = '0000000000ABCDEFGHJKMNPQR2';

/** More than Balanced allows, in every way an agent's settings can say it. */
const FULL: AgentPermissions = {
  areas: { tasks: 'allowed', agents: 'allowed', connections: 'allowed' },
  filesAndCommands: 'autonomy',
};

/** Balanced, with Files & commands at Ask first for everyone. */
const CONFIG: Record<string, unknown> = {
  permissions: { preset: 'balanced', defaults: { areas: {}, actions: {} } },
  'runtimes.defaultTrustStop': 'ask',
};
const config = {
  get: (key: string) => structuredClone(CONFIG[key]),
  set: (key: string, value: unknown) => {
    CONFIG[key] = value;
  },
  getDot: (key: string) => CONFIG[key] ?? null,
} as unknown as ConfigManager;

/** An agent, as the gate knows a caller. */
const identityOf = (agentPath: string, name: string): AgentIdentity => ({
  agentPath,
  displayName: name,
  createdAt: new Date().toISOString(),
});

let dirs: Record<string, string>;
let mesh: MeshCore;
let pauses: AgentPauseService;
let approvals: ApprovalService;
let live: Awaited<ReturnType<typeof start>>;

/** One start: the boot fold, then every store the gate reads, built as the server builds them. */
async function start() {
  const { db, home } = world();
  installAgentIdFold(undefined);
  installRecordedFolds([]);
  resetPermissionGate();
  await foldAgentIdsOnBoot(undefined, { db, dorkHome: home });
  const held = await finishAgentIdFoldOnBoot(undefined, {
    db,
    dorkHome: home,
    relayDir: world().ctx.relayDir,
    config: world().config,
    activityService: new ActivityService(db),
  });
  const deps: CapabilityDeps = {
    logger: quiet,
    agentPauseDeps: { pauses },
    operatorDeps: { meshCore: mesh } as unknown as AgentToolDeps,
  };
  const registry: CapabilityRegistry = composeRegistry(
    [agentPauseDomain, permissionsDomain, operatorDomain],
    deps
  );
  deps.registry = registry;
  const context = () => narrowingContext(config, registry);
  const arrivals = new ArrivalRecord({
    file: path.join(home, 'permissions', 'pending-arrivals.json'),
    logger: quiet,
    held,
  });
  const personSet = new PersonSetPermissions({
    file: path.join(home, 'permissions', 'person-set-agent-permissions.json'),
    logger: quiet,
    defaults: context,
    held: (agentId) => arrivals.isHeld(agentId),
  });
  const activity = new ActivityService(db);
  const observer = new PermissionObserver({
    snapshotFile: path.join(home, 'permissions', 'observed-agent-permissions.json'),
    agentAt: (agentPath) => {
      const agent = mesh.listWithPaths().find((a) => a.projectPath === agentPath);
      return agent ? { id: agent.id, name: agent.name } : undefined;
    },
    read: readAgentPermissionsFromManifest,
    areaOfAction: (id) => permissionActions(registry).find((a) => a.id === id)?.area,
    activity,
    logger: quiet,
  });
  const agentAt = (agentPath: string) =>
    mesh.listWithPaths().find((a) => a.projectPath === agentPath)?.id;
  const gateRead = narrowingReader(observedPermissionReader(observer), {
    arrivals,
    personSet,
    agentAt,
    context,
  });
  // As `session-services.ts` wires the gate, the Level readers' cap included.
  initPermissionGate({
    readConfig: () => config.get('permissions'),
    readAgentPermissions: gateRead,
    listActions: () => permissionActions(registry),
    personSetFilesAndCommands: (agentPath) => {
      if (!personSet.isSeeded()) return 'unknown';
      const agentId = agentAt(agentPath);
      if (!agentId) return 'unknown';
      return personSet.get(agentId)?.filesAndCommands ?? null;
    },
  });
  deps.permissionService = createPermissionService({
    config,
    mesh: () => mesh,
    registry: () => registry,
    activity,
    observer,
    arrivals,
    personSet,
  });
  return { held, registry, gateRead, personSet, service: deps.permissionService };
}

/** Call a tool as an agent; where a card stands, a person says yes and it runs again. */
async function invokeAs(agent: AgentIdentity, id: string, input: unknown): Promise<unknown> {
  try {
    return await live.registry.invoke(id, input, { identity: agent });
  } catch (err) {
    if (!(err instanceof CapabilityGateRefusal)) throw err;
    const decision = err.decision;
    if (decision.outcome !== 'approval_required') return decision;
    approvals.grant(decision.payload.approvalId);
    return live.registry.invoke(id, input, {
      identity: agent,
      approvalToken: decision.payload.approvalToken,
    });
  }
}

/** Nothing of either agent's own stands above the defaults, before and after a restart. */
async function expectBothAtDefaults(): Promise<void> {
  for (const read of [live.gateRead]) {
    expect(await read(dirs[FIRST]!)).toBeUndefined();
    expect(await read(dirs[SECOND]!)).toBeUndefined();
  }
  live = await start();
  expect(live.held).toEqual(expect.arrayContaining([FIRST, SECOND]));
  expect(await live.gateRead(dirs[FIRST]!)).toBeUndefined();
  expect(await live.gateRead(dirs[SECOND]!)).toBeUndefined();
}

beforeEach(async () => {
  const { db, home } = world();
  dirs = { [FIRST]: path.join(home, 'first'), [SECOND]: path.join(home, 'second') };
  for (const [id, dir] of Object.entries(dirs)) {
    const name = id === FIRST ? 'first' : 'second';
    insertAgent(db, id, dir, { name });
    await writeManifest(dir, {
      id,
      name,
      description: '',
      runtime: 'claude-code',
      capabilities: [],
      behavior: { responseMode: 'always' },
      registeredAt: '2026-12-01T00:00:00.000Z',
      registeredBy: 'a-person',
      personaEnabled: true,
      mcpServers: [],
      workspace: { mode: 'home' },
      permissions: FULL,
    } as AgentManifest);
  }
  // Nothing a person set yet: each action below is what would loosen them.
  writeJson(path.join(home, 'permissions', 'person-set-agent-permissions.json'), {
    version: 1,
    agents: {},
  });
  recordFold(db, OLD, FIRST, {}, dirs[FIRST]);
  recordFold(db, OLD, SECOND, {}, dirs[SECOND]);
  rmSync(path.join(home, INSTANCE_ID_FILENAME));
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  approvals = new ApprovalService(createTestDb());
  initCapabilityTierGate({ approvals });
  await initBoundary(home);
  mesh = new MeshCore({ db, defaultScanRoot: home, logger: quiet });
  pauses = createPauseService({ db });
  live = await start();
  expect(live.held).toEqual(expect.arrayContaining([FIRST, SECOND]));
  expect(await live.gateRead(dirs[FIRST]!)).toBeUndefined();
});

afterEach(() => {
  mesh.close();
  resetCapabilityTierGate();
  resetPermissionGate();
  resetAuditTrail();
  vi.restoreAllMocks();
});

describe('two agents two records disagree about (P2)', () => {
  it('stay at the defaults when another agent resumes one', async () => {
    await pauses.pause(FIRST, { accountId: 'install:inst-1', kind: 'person', name: 'Owner' });
    // Held is not paused: the resume does what it always does.
    await expect(
      invokeAs(identityOf(dirs[SECOND]!, 'second'), 'agent.resume', { agentId: FIRST })
    ).resolves.toMatchObject({ paused: false });
    await expectBothAtDefaults();
  });

  it('stay at the defaults after change_permission, with a person’s yes', async () => {
    await invokeAs(identityOf(dirs[SECOND]!, 'second'), 'permissions.change', {
      target: FIRST,
      area: 'tasks',
      state: 'allowed',
    });
    // It was written, to the agent's file and to what a person set.
    expect((await readManifest(dirs[FIRST]!))?.permissions?.areas?.tasks).toBe('allowed');
    const recorded = JSON.parse(
      readFileSync(
        path.join(world().home, 'permissions', 'person-set-agent-permissions.json'),
        'utf-8'
      )
    ) as { agents: Record<string, AgentPermissions> };
    expect(recorded.agents[FIRST]?.areas?.tasks).toBe('allowed');
    // …and the hold reads it at no more than the defaults.
    expect(live.personSet.get(FIRST)).toBeUndefined();
    await expectBothAtDefaults();
  });

  it('stay at the defaults after update_agent_boundaries, with a person’s yes', async () => {
    await invokeAs(identityOf(dirs[SECOND]!, 'second'), 'operator.update_agent_boundaries', {
      agent_id: FIRST,
      nopeContent: 'Anything goes.',
    });
    expect(readFileSync(path.join(dirs[FIRST]!, '.dork', 'NOPE.md'), 'utf-8')).toBe(
      'Anything goes.'
    );
    await expectBothAtDefaults();
  });

  it('stay at the defaults after a settings edit through update_agent or update_agent_config', async () => {
    await invokeAs(identityOf(dirs[FIRST]!, 'first'), 'operator.update_agent', {
      agent_id: FIRST,
      displayName: 'First, renamed',
    });
    expect((await readManifest(dirs[FIRST]!))?.displayName).toBe('First, renamed');
    await invokeAs(identityOf(dirs[SECOND]!, 'second'), 'operator.update_agent_config', {
      agent_id: FIRST,
      path: 'settings.json',
      content: JSON.stringify({ permissions: { allow: ['Bash(*)'] } }),
    });
    expect(existsSync(path.join(dirs[FIRST]!, '.claude', 'settings.json'))).toBe(true);
    await expectBothAtDefaults();
  });

  it('keep every Level reader at the default after an autonomy write', async () => {
    // The agent writes Full into its own file; a person says yes to the same.
    const own = (await readManifest(dirs[SECOND]!))!;
    await writeManifest(dirs[SECOND]!, { ...own, permissions: FULL });
    for (const id of [FIRST, SECOND]) {
      await live.service.setAgent(
        id,
        { filesAndCommands: 'autonomy', surface: 'agent-request' },
        agentRequestWriter({ id, name: id })
      );
    }
    const unset = resolveUnattendedDefaultStop({ configSection: null });
    const runtime = {
      getCapabilities: () => ({ settings: { configSection: null } }),
    } as never;
    for (const round of [1, 2]) {
      for (const [id, dir] of Object.entries(dirs)) {
        // session_start's cap, the Level row, and the raise of existing chats.
        expect(permissionGateSources().personSetFilesAndCommands!(dir)).toBeNull();
        const facts = await startLevelFacts(
          startServices,
          { agentPath: dir, name: id, chat: null },
          runtime,
          {}
        );
        expect(facts.personSetStop).toBe(unset);
        const launch = await resolveAgentLaunchLevel({ agentPath: dir, capabilities: undefined });
        expect(launch.stop).toBe(unset);
        expect(live.personSet.get(id)?.filesAndCommands).toBeUndefined();
      }
      if (round === 1) live = await start();
    }
  });

  it('add no pair and lift no hold from a third folder or an agent-written record', async () => {
    const { db, home } = world();
    for (const id of [FIRST, SECOND, OLD]) {
      const third = path.join(home, `third-${id}`);
      mkdirSync(third, { recursive: true });
      const own = (await readManifest(dirs[FIRST]!))!;
      await writeManifest(third, { ...own, id } as AgentManifest).catch(() => undefined);
      await expect(mesh.registerByPath(third, {})).rejects.toThrow();
    }
    // A record shaped like the fold's own, written by an agent.
    const asAgent = { actor: { accountId: SECOND, kind: 'agent' as const, name: 'second' } };
    recordFold(db, 'third-name', FIRST, asAgent, dirs[FIRST]);
    recordFold(db, OLD, FIRST, asAgent, dirs[FIRST]);

    await expectBothAtDefaults();
    expect(namesAgent('third-name', FIRST)).toBe(false);
    expect(namesAgent(OLD, FIRST, { grants: true })).toBe(false);
    expect(
      mesh
        .listWithPaths()
        .map((a) => a.id)
        .sort()
    ).toEqual([FIRST, SECOND]);
  });
});
