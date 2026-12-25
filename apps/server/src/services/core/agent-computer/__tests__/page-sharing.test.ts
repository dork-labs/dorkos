/**
 * Who a published page is shared with is the home's to change, whatever the chat that asks may
 * do: the real capabilities, gate and in-session tool call, with handlers that only say they ran,
 * so no page is ever shared.
 *
 * @vitest-environment node
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import { env } from '../../../../env.js';
import { ApprovalService } from '../../approvals/index.js';
import type { CapabilityDefinition } from '../../capabilities/capability-definition.js';
import { invokeCapabilityAsMcpResult } from '../../capabilities/mcp-projection.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../capabilities/permission-enforcement.js';
import { composeRegistry } from '../../capabilities/registry.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../capabilities/tier-enforcement.js';
import { composeCapabilityRegistryForDocs } from '../../self-description/dorkos-registry.js';
import { noteChosenTurn, resetChosenTurns } from '../../turn-power/full-autonomy.js';
import { noteReadMark, resetLiveOutsiderTurns } from '../../turn-power/live-outsider-turns.js';

const AGENT = { agentPath: '/made-up/scout', displayName: 'Scout', createdAt: '' };
const PAGE = { pageId: 'made-up-page' };
const EMAIL = { kind: 'address', value: 'reader@example.test' };

/** Each sharing action, with an input its own schema takes. */
const SHARING: [id: string, input: Record<string, unknown>][] = [
  ['page.share_link', PAGE],
  ['page.list_add', { ...PAGE, add: EMAIL }],
  ['page.share_password', PAGE],
  ['page.new_password', PAGE],
  ['page.unshare', PAGE],
];

const startingRole = env.DORKOS_SERVER_ROLE;
const real = composeCapabilityRegistryForDocs();
const run = vi.fn(async () => ({ ran: true }));

beforeEach(() => {
  run.mockClear();
  initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
});

afterEach(() => {
  env.DORKOS_SERVER_ROLE = startingRole;
  resetCapabilityTierGate();
  resetPermissionGate();
  resetChosenTurns();
  resetLiveOutsiderTurns();
});

/** Call one from a chat set to Full, in a turn that has read words from outside. */
async function callFromFullChat(id: string, input: Record<string, unknown>) {
  const sessionId = randomUUID();
  noteChosenTurn(sessionId, { asks: 'never', reach: 'everything' }, false);
  noteReadMark(sessionId, AGENT.agentPath);
  const capability = {
    ...real.get(id)!,
    preflight: undefined,
    describeApprovalSubject: undefined,
    invoke: run,
  } as unknown as CapabilityDefinition;
  const registry = composeRegistry([{ name: 'page', capabilities: [capability] }], {
    logger: noopLogger,
  });
  return invokeCapabilityAsMcpResult(registry, id, input, {
    identity: AGENT,
    agentIdentityPresented: true,
    sessionId,
    mcpServer: 'in-session',
  });
}

describe('sharing a published page, from a chat set to Full in a marked turn', () => {
  it.each(SHARING)('%s runs on a normal computer', async (id, input) => {
    env.DORKOS_SERVER_ROLE = 'computer';
    const answer = await callFromFullChat(id, input);
    expect(run, JSON.stringify(answer)).toHaveBeenCalledTimes(1);
  });

  it.each(SHARING)('%s is the home’s on an agent computer', async (id, input) => {
    env.DORKOS_SERVER_ROLE = 'agent-computer';
    const answer = await callFromFullChat(id, input);
    expect(JSON.stringify(answer)).toContain('Only its hub changes its published pages.');
    expect(run).not.toHaveBeenCalled();
  });
});
