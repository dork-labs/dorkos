/** Real capability, policy, approval, first metadata and dispatch. Only runtime work is scripted. */
import { afterEach, type Mock, vi } from 'vitest';
import '../../../../conversations/chat-origin/__tests__/starter-rows.fixture.js'; // the Mac boot's starter rows
import { agents, eq, sessionMetadata } from '@dorkos/db';
import { join } from 'node:path';
import { initConfigManager } from '../../../config-manager.js';
import { wirePreparedStarts } from '../../../../../startup/steps/capability-wiring/prepared-starts.js';
import { composeDorkOsCapabilityRegistry } from '../../../self-description/dorkos-registry.js';
import { setAgentPathLookup } from '../../../../mesh/agent-path-lookup.js';
import { resetAgentIdentityService } from '../../../agent-identity/index.js';
import { createCapabilityAttributionObserver } from '../../../agent-identity/capability-attribution.js';
import { ActivityService } from '../../../../record/activity/activity-service.js';
import { AuditLog } from '../../../../record/audit/audit-log.js';
import { AccountIds } from '../../../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../../../record/audit/audit-trail.js';
import { resetSessionVisibility } from '../../../../record/audit/session-visibility.js';
import { noopLogger } from '@dorkos/shared/logger';
import type { PermissionConfigInput } from '@dorkos/shared/permissions';
import { createCoreToolReach } from '../../../../../startup/agent-tool-reach/core-tool-reach.js';
import {
  preparedComputer,
  recheckRegisteredSpinOff,
} from '../../../../../startup/agent-tool-reach/session-start.js';
import type { AgentToolDeps } from '../../../agent-tool-kit/agent-tool-kit.js';
import { ApprovalService } from '../../../approvals/index.js';
import {
  type CapabilityRegistry,
  composeRegistry,
  initCapabilityTierGate,
  initPermissionGate,
  resetCapabilityTierGate,
  resetPermissionGate,
} from '../../../capabilities/index.js';
import { writeSessionSettings } from '../../../runtime-seam/save-session-settings.js';
import {
  AGENT,
  ROOT,
  chats,
  db,
  inner,
  record,
  useHandOverNow,
} from '../../../../runs/__tests__/hand-over-now.fixture.js';
import { setSpinOffTurnPort } from '../../../../conversations/chat-messages/startup/spin-off-startup.js';
import { PreparedStartOwner } from '../../../../conversations/chat-messages/spin-off/prepared-start-owner.js';
import { CODEX_APP_SERVER_PERMISSION_MODES } from '../../../../runtimes/codex/runtime-constants.js';
import { chatStartSpinOffToolsDomain } from '../start-spin-off-capability.js';
import { prepareRegisteredSpinOff } from '../prepare-spin-off.js';

useHandOverNow('codex');
/** The caller and request shared by capability and REST checks. */
const identity = {
  agentPath: AGENT.home,
  displayName: 'Scout',
  createdAt: '2026-01-01T00:00:00.000Z',
};
const owner = { id: AGENT.id, path: AGENT.home };
const input = {
  prompt: 'Sort blue pieces.',
  cwd: AGENT.home,
  runtime: 'codex',
  model: 'fixture-small',
  permissionMode: 'acceptEdits',
};
let starts: PreparedStartOwner;
/** Start the real permission and session owners with a scripted runtime. */
export function setup(managed = false) {
  // The settings give the agent its stop; with none, its starts are held to the lowest level.
  initConfigManager(join(ROOT, 'test-config'));
  setSpinOffTurnPort({ handOver: record.handOver, port: () => record.port });
  inner.getCapabilities.mockReturnValue({
    ...inner.getCapabilities(),
    supportsAccounts: false,
    permissionModes: CODEX_APP_SERVER_PERMISSION_MODES,
  });
  const mesh = {
    listWithPaths: () => db.select().from(agents).all(),
    getByPath: (path: string) => db.select().from(agents).where(eq(agents.projectPath, path)).get(),
  };
  const deps = {
    meshCore: mesh,
    coreReach: createCoreToolReach(),
  } as unknown as AgentToolDeps;
  const config: PermissionConfigInput = {
    preset: 'trusted',
    defaults: { areas: {}, actions: { session_start: 'allowed' } },
  };
  const approvals = new ApprovalService(db);
  let stop: 'act' | 'ask' = 'act';
  initCapabilityTierGate({ approvals });
  initPermissionGate({ readConfig: () => config, personSetFilesAndCommands: () => stop });
  const audit: Mock = vi.fn();
  if (managed) {
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({ db, installId: 'fixture', readOwnerAccount: () => null }),
    });
    audit.mockImplementation(createCapabilityAttributionObserver(new ActivityService(db)));
  }
  const refs = {
    mcpToolDeps: deps,
    capabilityRegistry: undefined as CapabilityRegistry | undefined,
  };
  if (managed) setAgentPathLookup(mesh);
  starts = managed
    ? wirePreparedStarts(refs, db)!
    : new PreparedStartOwner(db, {
        computer: preparedComputer,
        boot: record.store.epoch,
        hasRunForKey: record.store.hasRunForKey,
        ownerIsCurrent: (a) =>
          db.select().from(agents).where(eq(agents.id, a.id)).get()?.projectPath === a.path,
        hasLiveSession: () => false,
        writeSettings: writeSessionSettings,
        handOver: record.handOverPrepared,
        revalidate: (agent, start, review) =>
          recheckRegisteredSpinOff(registry, async () => identity, deps)(agent, start, review),
      });
  const services = { logger: noopLogger, operatorDeps: deps };
  const registry: CapabilityRegistry = managed
    ? composeDorkOsCapabilityRegistry({ ...services, preparedStarts: starts }, audit)
    : composeRegistry([chatStartSpinOffToolsDomain], services, audit);
  refs.capabilityRegistry = registry;
  if (!managed) starts.startMaintenance();
  type Options = { model?: string; account?: string; approvalToken?: string };
  const prepare = async ({ approvalToken, ...overrides }: Options = {}) => {
    const caller = { identity, owner, approvalToken };
    const args = { ...input, ...overrides };
    const key = await prepareRegisteredSpinOff(registry, starts, caller, args);
    chats.push(key.sessionId);
    return key;
  };
  const tighten = () => {
    stop = 'ask';
  };
  return { config, approvals, registry, audit, prepare, tighten };
}
afterEach(async () => {
  await starts?.close();
  setSpinOffTurnPort(undefined);
  resetCapabilityTierGate();
  resetPermissionGate();
  resetSessionVisibility();
  resetAgentIdentityService();
  resetAuditTrail();
  setAgentPathLookup(undefined);
});
/** Look up a prepared or released chat in the real metadata store. */
export const setting = (id: string) =>
  db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, id)).get();

export { identity, owner, input, starts };
