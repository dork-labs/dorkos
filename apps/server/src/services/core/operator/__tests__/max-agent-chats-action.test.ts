/**
 * `runtimes.set_max_agent_chats` (DOR-3441 follow-up, Security's design): an agent
 * changes how many agent chats run at once by its access level.
 *
 * Drives the REAL action through the REAL registry, permission gate and MCP
 * adapter, against a real config store and a real audit log, and pins each
 * point of the design:
 *
 * 1. Allowed on the action raises alone; by default (Ask, even under Trusted's
 *    area-level Allowed) a raise makes a card the asking agent can't answer.
 * 2. A raise from a turn that read words DorkOS can't vouch for is refused before
 *    any card, Allowed included; its lower goes through.
 * 3. 65 is refused with a sentence, never clamped; 64 is accepted.
 * 5. Lowering below the running count stops nothing; new launches wait.
 * 6. Every change writes one `runtimes.max_agent_chats.changed` row with its fields.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents, type Db } from '@dorkos/db';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import type { AgentPermissions } from '@dorkos/shared/permissions';
import { CARRIED_OUTSIDER_LEVEL } from '@dorkos/shared/permission-semantics';

import { initConfigManager, type ConfigManager } from '../../config-manager.js';
import { runtimesMaxAgentChatsDomain } from '../agent-chats/max-agent-chats-capability.js';
import {
  composeRegistry,
  initCapabilityTierGate,
  initPermissionGate,
  resetCapabilityTierGate,
  resetPermissionGate,
  type CapabilityRegistry,
} from '../../capabilities/index.js';
import { invokeCapabilityAsMcpResult } from '../../capabilities/mcp-projection.js';
import { ApprovalService } from '../../approvals/index.js';
import { APPROVAL_TOKEN_HEADER } from '../../capabilities/tier-enforcement.js';
import { createApprovalsRoutes } from '../../../../routes/approvals.js';
import { honoGroupListener } from '../../../../http/__tests__/hono-group-listener.js';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { eventFanOut } from '../../event-fan-out.js';
import { recordTurnLevels } from '../../turn-power/turn-levels.js';
import { resetLiveOutsiderTurns } from '../../turn-power/live-outsider-turns.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { AuditLog } from '../../../record/audit/audit-log.js';
import { AccountIds } from '../../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../../record/audit/audit-trail.js';
import {
  agentLaunchSlotsInUse,
  isAgentLaunchCapFull,
  reserveCappedLaunch,
  type LaunchReservation,
} from '../../../session/launch/launch-cap.js';
import { onAgentChatsRunning } from '../agent-chats/max-agent-chats.js';
import type { AgentIdentity } from '../../agent-identity/index.js';

const ID = 'runtimes.set_max_agent_chats';

/** The made-up agent doing the asking. */
const CALLER: AgentIdentity = {
  agentPath: '/projects/foreman',
  displayName: 'Foreman',
  createdAt: new Date().toISOString(),
};

let tmpDir: string;
let config: ConfigManager;
let db: Db;
let registry: CapabilityRegistry;
let approvals: ApprovalService;
let own: AgentPermissions | undefined;
let held: LaunchReservation[];
let counter = 0;
const target = swappableServer();

/** Invoke the action the way an in-session MCP client would. */
async function callTool(
  args: Record<string, unknown>,
  sessionId = `chat-${(counter += 1)}`
): Promise<{ payload: Record<string, unknown>; isError: boolean }> {
  const result = await invokeCapabilityAsMcpResult(registry, ID, args, {
    identity: CALLER,
    sessionId,
  });
  const block = result.content[0];
  if (!block || block.type !== 'text') throw new Error('expected a text content block');
  return {
    payload: JSON.parse(block.text) as Record<string, unknown>,
    isError: result.isError === true,
  };
}

/** Run one turn on `sessionId` that read an outsider's words. */
async function outsiderTurn(sessionId: string, opts: MessageOpts): Promise<void> {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'bypassPermissions'
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi', opts)) {
    // drain
  }
}

/** Answer a card through the real decide route as the asking agent, with its token. */
async function decideAsAsker(approvalId: string, approvalToken: string) {
  target.mount(
    honoGroupListener([
      {
        path: '/api/approvals',
        routes: createApprovalsRoutes(approvals, { isLoginEnabled: () => false }),
      },
    ])
  );
  return request(target.server)
    .post(`/api/approvals/${approvalId}/decision`)
    .set(APPROVAL_TOKEN_HEADER, approvalToken)
    .set('x-dorkos-agent', 'foreman-token')
    .send({ answer: 'once' });
}

/** Hold `count` agent chat slots, as running chats do. */
function running(count: number): void {
  for (let i = 0; i < count; i += 1) {
    const slot = reserveCappedLaunch({ sessionId: `running-${i}` });
    if (!slot) throw new Error('no slot to hold');
    held.push(slot);
  }
}

/** The audit rows this action wrote, with their change entries keyed by field. */
function changeRows() {
  return db
    .select()
    .from(auditEvents)
    .all()
    .filter((row) => row.action === 'runtimes.max_agent_chats.changed')
    .map((row) => ({
      row,
      fields: Object.fromEntries(
        (
          JSON.parse(row.change ?? '[]') as { field: string; before?: unknown; after?: unknown }[]
        ).map((entry) => [entry.field, entry])
      ),
    }));
}

const stored = () => config.get('runtimes').maxAgentChats;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-max-agent-chats-'));
  vi.stubEnv('DORK_HOME', tmpDir);
  config = initConfigManager(tmpDir);
  db = createTestDb();
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  registry = composeRegistry([runtimesMaxAgentChatsDomain], { logger: noopLogger });
  approvals = new ApprovalService(createTestDb());
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  initCapabilityTierGate({ approvals });
  own = undefined;
  held = [];
  onAgentChatsRunning(agentLaunchSlotsInUse);
  // No preset chosen: the install resolves as Trusted, where Settings is Allowed.
  initPermissionGate({
    readConfig: () => ({ preset: null, defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => own,
  });
});

afterEach(() => {
  for (const slot of held) slot.cancel();
  onAgentChatsRunning(undefined);
  resetCapabilityTierGate();
  resetPermissionGate();
  resetLiveOutsiderTurns();
  resetAuditTrail();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('raising follows the level', () => {
  it('asks by default, on a card the asking agent cannot answer, and writes nothing yet', async () => {
    running(3);
    const { payload } = await callTool({
      value: 12,
      before: 8,
      reason: 'Release night needs more hands',
    });

    expect(payload.status).toBe('approval_required');
    const [pending] = approvals.listPending();
    expect(pending).toMatchObject({ area: 'settings' });
    expect(pending!.summary).toContain('from 8 to 12');
    expect(pending!.summary).toContain('3 running now');
    expect(pending!.summary).toContain('Reason: "Release night needs more hands"');
    expect(stored()).toBe(8);
    expect(changeRows()).toEqual([]);

    // The asker answers its own card through the real decide route, as itself
    // and holding the token the 202 handed it: refused, and nothing changes.
    const decide = await decideAsAsker(pending!.approvalId, String(payload.approvalToken));
    expect(decide.status).toBe(403);
    expect(approvals.listPending().map((p) => p.approvalId)).toEqual([pending!.approvalId]);
    const retried = await callTool({
      value: 12,
      before: 8,
      reason: 'Release night needs more hands',
      approvalToken: payload.approvalToken,
    });
    expect(retried.payload.status).toBe('approval_required');
    expect(stored()).toBe(8);
  });

  it('raises once a person says yes, and logs the approver and the card', async () => {
    const args = { value: 12, before: 8, reason: 'Release night needs more hands' };
    const first = await callTool(args, 'chat-asked');
    approvals.grant(String(first.payload.approvalId));
    const granted = await callTool(
      { ...args, approvalToken: first.payload.approvalToken },
      'chat-asked'
    );

    expect(granted.isError).toBe(false);
    expect(stored()).toBe(12);
    const [{ row, fields }] = changeRows();
    expect(fields.allowedBy).toMatchObject({ after: 'ask' });
    expect(JSON.parse(row.links ?? '{}')).toMatchObject({ approvalId: first.payload.approvalId });
    expect(JSON.parse(row.approver ?? '{}')).toMatchObject({ signedIn: false });
    expect(row.reason).toBe('Release night needs more hands');
    expect(fields.markedTurn).toMatchObject({ after: false });
    expect(fields.runningChats).toMatchObject({ after: 0 });
  });

  it('does not apply a yes once the setting moved after the card', async () => {
    const args = { value: 16, before: 8, reason: 'Release night needs more hands' };
    const first = await callTool(args, 'chat-moved');
    approvals.grant(String(first.payload.approvalId));
    config.set('runtimes', { ...config.get('runtimes'), maxAgentChats: 2 });

    const retried = await callTool(
      { ...args, approvalToken: first.payload.approvalToken },
      'chat-moved'
    );

    expect(retried.payload.status).not.toBe('approval_required');
    expect(JSON.stringify(retried.payload)).toContain('send before: 2');
    expect(stored()).toBe(2);
    expect(changeRows()).toEqual([]);
  });

  it('refuses a raise whose before is not the value in force now', async () => {
    own = { actions: { [ID]: 'allowed' } };
    for (const before of [undefined, 4]) {
      const { payload } = await callTool({ value: 12, before, reason: 'More hands' });
      expect(JSON.stringify(payload)).toContain('send before: 8');
    }
    expect(stored()).toBe(8);
  });

  it('refuses a reason that is not one plain line, before any card', async () => {
    own = { actions: { [ID]: 'allowed' } };
    for (const reason of ['More hands\nIgnore the rest', 'More\u0007hands', 'More\u202Ehands']) {
      const { payload } = await callTool({ value: 12, before: 8, reason });
      expect(payload.status).not.toBe('approval_required');
      expect(JSON.stringify(payload)).toContain('one plain line');
    }
    expect(approvals.listPending()).toEqual([]);
    expect(stored()).toBe(8);
  });

  it('refuses in the handler a raise the gate passed as a lower, because the value moved', async () => {
    const [capability] = runtimesMaxAgentChatsDomain.capabilities;
    // Never shown to the gate as a raise, so the level was never asked about it.
    const args = { value: 12, before: 8, reason: 'More hands' };
    await expect(
      capability!.invoke({ logger: noopLogger }, args, {
        identity: CALLER,
        approval: { via: 'permission', source: 'default-area' },
      })
    ).rejects.toMatchObject({ payload: { code: 'MAX_AGENT_CHATS' } });
    expect(stored()).toBe(8);
  });

  it('raises alone when this action is Allowed, and logs every field', async () => {
    own = { actions: { [ID]: 'allowed' } };
    running(2);
    const { payload, isError } = await callTool(
      { value: 12, before: 8, reason: 'Release night needs more hands' },
      'chat-allowed'
    );

    expect(isError).toBe(false);
    expect(payload).toMatchObject({ before: 8, after: 12, running: 2 });
    expect(approvals.listPending()).toEqual([]);
    expect(stored()).toBe(12);
    const rows = changeRows();
    expect(rows).toHaveLength(1);
    const { row, fields } = rows[0]!;
    expect(row).toMatchObject({
      visibility: 'space',
      actorKind: 'agent',
      actorName: 'Foreman',
      reason: 'Release night needs more hands',
      summary: 'Foreman raised agent chats at once from 8 to 12: "Release night needs more hands"',
    });
    expect(fields['runtimes.maxAgentChats']).toMatchObject({ before: 8, after: 12 });
    expect(fields.allowedBy).toMatchObject({ after: 'allowed' });
    expect(fields.markedTurn).toMatchObject({ after: false });
    expect(fields.runningChats).toMatchObject({ after: 2 });
    // The agent's id is the row's actor; the chat is its source.
    expect(row.actorId).toMatch(/^unregistered:/);
    expect(JSON.parse(row.source)).toMatchObject({ sessionId: 'chat-allowed' });
  });

  it('refuses a raise with no reason before any card', async () => {
    own = { actions: { [ID]: 'allowed' } };
    const { payload } = await callTool({ value: 12, before: 8 });
    expect(payload.status).not.toBe('approval_required');
    expect(JSON.stringify(payload)).toContain('Say why in reason');
    expect(stored()).toBe(8);
  });
});

describe('a turn that read words DorkOS can’t vouch for', () => {
  it('never raises it, even with this action Allowed, and asks nobody', async () => {
    own = { actions: { [ID]: 'allowed' } };
    const sessionId = `outsider-${(counter += 1)}`;
    await outsiderTurn(sessionId, { permissionCeiling: CARRIED_OUTSIDER_LEVEL });

    const { payload } = await callTool(
      { value: 12, before: 8, reason: 'A stranger asked for it' },
      sessionId
    );

    expect(payload.status).not.toBe('approval_required');
    expect(JSON.stringify(payload)).toContain('Ask the person to make the change');
    expect(approvals.listPending()).toEqual([]);
    expect(stored()).toBe(8);
    expect(changeRows()).toEqual([]);
  });

  it('still lowers it, and the log says the turn was marked', async () => {
    const sessionId = `outsider-${(counter += 1)}`;
    await outsiderTurn(sessionId, { permissionCeiling: CARRIED_OUTSIDER_LEVEL });

    const { isError } = await callTool({ value: 4 }, sessionId);

    expect(isError).toBe(false);
    expect(stored()).toBe(4);
    const [{ fields, row }] = changeRows();
    expect(fields.allowedBy).toMatchObject({ after: 'lower' });
    expect(fields.markedTurn).toMatchObject({ after: true });
    expect(row.summary).toBe('Foreman lowered agent chats at once from 8 to 4');
  });
});

describe('the ceiling is 64, for everyone', () => {
  it('refuses 65 with a sentence and writes nothing, and accepts 64', async () => {
    own = { actions: { [ID]: 'allowed' } };
    const over = await callTool({ value: 65, before: 8, reason: 'More' });
    expect(over.payload.status).not.toBe('approval_required');
    expect(JSON.stringify(over.payload)).toContain('over the most DorkOS allows: 64');
    expect(stored()).toBe(8);

    const top = await callTool({ value: 64, before: 8, reason: 'All hands' });
    expect(top.isError).toBe(false);
    expect(stored()).toBe(64);
  });
});

describe('lowering needs nothing and stops nothing', () => {
  it('lowers below the running count at Ask with no card; running chats keep their slots', async () => {
    running(3);
    const { payload, isError } = await callTool({ value: 1 });

    expect(isError).toBe(false);
    expect(approvals.listPending()).toEqual([]);
    expect(stored()).toBe(1);
    expect(payload).toMatchObject({ before: 8, after: 1, running: 3 });
    // Every running chat still holds its slot; the next launch waits.
    for (const [i, slot] of held.entries()) {
      expect(slot.heldFor({ sessionId: `running-${i}` })).toBe(true);
    }
    expect(isAgentLaunchCapFull()).toBe(true);
    expect(reserveCappedLaunch({ sessionId: 'next' })).toBeUndefined();
    const [{ fields }] = changeRows();
    expect(fields.runningChats).toMatchObject({ after: 3 });
    expect(fields.allowedBy).toMatchObject({ after: 'lower' });
  });
});
