/**
 * A marked turn keeps its marks through the tools port, end to end (spec
 * `computer-side-starts-alone` §5.1, C10-5b; Security's live M1 row and H2).
 *
 * An OpenCode turn that carries an outsider's words calls an action that asks
 * in a marked turn, through the loopback listener, the port, the registry's
 * real gate and the loopback hold: its card is raised on the turn's own queue
 * and the call waits. The same call on an unmarked turn runs with no card.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CARRIED_OUTSIDER_LEVEL } from '@dorkos/shared/permission-semantics';
import { ApprovalService } from '../../../core/approvals/index.js';
import type { AgentIdentity } from '../../../core/agent-identity/index.js';
import {
  composeRegistry,
  defineCapability,
  type CapabilityDomain,
} from '../../../core/capabilities/index.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../core/capabilities/tier-enforcement.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../../core/capabilities/permission-enforcement.js';
import { recordTurnLevels } from '../../../core/turn-power/turn-levels.js';
import { resetLiveOutsiderTurns } from '../../../core/turn-power/live-outsider-turns.js';
import type { RuntimeToolCaller } from '../../../core/connections-lease/index.js';
import { createServerPrincipal } from '../../../connectors/principal/server-principal.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../claude-code/runtime-constants.js';
import { OpenCodeToolTurnContext } from '../../opencode/tool-turn/context.js';
import { loopbackHold } from '../../../../startup/agent-tool-reach/loopback-hold.js';
import { agentToolsTestServer, liveRunReads } from './agent-tools-test-server.js';
import { holdTestTurnRules } from '../../../../__tests__/setup/turn-rules-wiring.js';

const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const identity = {
  agentPath: '/agents/a',
  displayName: 'Agent A',
  createdAt: '2026-09-08T00:00:00.000Z',
} as unknown as AgentIdentity;

let counter = 0;
const fresh = () => `port-marks-${(counter += 1)}`;
let approvals: ApprovalService;

/** Run one turn in `sessionId`, set to `stored`, so its marks and level are recorded. */
async function ran(sessionId: string, opts?: MessageOpts, stored = 'acceptEdits') {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => stored
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi', opts)) {
    // drain
  }
}

/** A probe under an id the gate asks for in a marked turn (`connectors.execute_write`). */
function registryWith(ran: () => void) {
  const domain: CapabilityDomain = {
    name: 'connectors',
    capabilities: [
      defineCapability({
        id: 'connectors.execute_write',
        title: 'Send a message from a connected account',
        description: 'Acts in an outside account.',
        tier: 'act',
        area: 'connections',
        input: z.object({}),
        output: z.object({ ok: z.boolean() }),
        surfaces: { mcp: { toolName: 'probe_execute_write', servers: ['in-session'] } },
        invoke: async () => {
          ran();
          return { ok: true };
        },
      }),
    ],
  };
  return composeRegistry([domain], { logger: noopLogger } as Parameters<typeof composeRegistry>[1]);
}

/** One live OpenCode turn in `sessionId`, what it delivered, and its loopback server. */
async function openCodeTurn(sessionId: string, run: () => void) {
  const delivered: Array<{ type: string }> = [];
  // The turn holds its rules object, as every sent turn does (C16).
  const runId = `${sessionId}-run`;
  holdTestTurnRules({ sessionId, runId });
  const turn = new OpenCodeToolTurnContext(
    () => true,
    () => 'default',
    { unattended: false, runId },
    new AbortController().signal,
    sessionId
  );
  turn.attach((event) => delivered.push(event as { type: string }));
  const principal = createServerPrincipal({
    kind: 'runtime',
    owner: { kind: 'local_install', installationId: 'install-a' },
    bindingId: `binding-${sessionId}`,
    runtime: 'opencode',
    canonicalSessionId: sessionId,
    agentId: AGENT,
    agentPath: '/agents/a',
    canonicalCwd: '/work/a',
  });
  const binding = { current: true };
  const hold = loopbackHold(
    { resolveToolTurn: async () => ({ read: () => turn.read()! }) as unknown as RuntimeToolCaller },
    approvals,
    () => binding.current
  );
  const server: McpServer = await agentToolsTestServer(
    registryWith(run),
    principal,
    identity,
    new Set(),
    liveRunReads(principal),
    new Set(),
    hold
  );
  const client = new Client({ name: 'port-marks', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  const cards = () => delivered.filter((event) => event.type === 'capability_approval_required');
  return { client, cards, binding };
}

beforeEach(() => {
  resetLiveOutsiderTurns();
  approvals = new ApprovalService(createTestDb());
  initCapabilityTierGate({ approvals });
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
});

afterEach(() => {
  resetCapabilityTierGate();
  resetPermissionGate();
  resetLiveOutsiderTurns();
  vi.restoreAllMocks();
});

describe('a marked OpenCode turn keeps its marks through the port (M1)', () => {
  it('raises the card and waits, and nothing runs until a person answers', async () => {
    const carried = fresh();
    await ran(carried, { permissionCeiling: CARRIED_OUTSIDER_LEVEL });
    const run = vi.fn();
    const { client, cards } = await openCodeTurn(carried, run);

    const answer = client.callTool({ name: 'probe_execute_write', arguments: {} });
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(run).not.toHaveBeenCalled();

    const approvalId = (cards()[0] as unknown as { data: { approval: { approvalId: string } } })
      .data.approval.approvalId;
    approvals.deny(approvalId);
    await answer;
    expect(run).not.toHaveBeenCalled();
    expect(cards()).toHaveLength(1);
  });

  it('each call gets one card, and one answer returns that call once (H2)', async () => {
    const carried = fresh();
    await ran(carried, { permissionCeiling: CARRIED_OUTSIDER_LEVEL });
    const run = vi.fn();
    const { client, cards } = await openCodeTurn(carried, run);

    // Two separate calls are two asks, as on Claude Code: one card each, never one shared.
    const first = client.callTool({ name: 'probe_execute_write', arguments: {} });
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    const second = client.callTool({ name: 'probe_execute_write', arguments: {} });
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    const ids = cards().map(
      (card) =>
        (card as unknown as { data: { approval: { approvalId: string } } }).data.approval.approvalId
    );
    expect(new Set(ids).size).toBe(2);

    approvals.deny(ids[0]!);
    await first;
    expect(cards()).toHaveLength(2);
    approvals.deny(ids[1]!);
    await second;
    expect(run).not.toHaveBeenCalled();
  });

  it('a yes for a call whose binding was revoked mid-hold runs nothing: not_your_run (C10-5d)', async () => {
    const carried = fresh();
    await ran(carried, { permissionCeiling: CARRIED_OUTSIDER_LEVEL });
    const run = vi.fn();
    const { client, cards, binding } = await openCodeTurn(carried, run);

    const answer = client.callTool({ name: 'probe_execute_write', arguments: {} });
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    // Revoked with no renewal since, so the turn itself has not ended.
    binding.current = false;
    const approvalId = (cards()[0] as unknown as { data: { approval: { approvalId: string } } })
      .data.approval.approvalId;
    approvals.grant(approvalId);

    // The port's not_your_run, as the agent reads it.
    expect(JSON.stringify(await answer)).toContain('not part of a running turn of yours');
    expect(run).not.toHaveBeenCalled();
    expect(approvals.claimVerdictDelivery(approvalId)).toBe(true);
  });

  it('the same call on an unmarked turn runs with no card', async () => {
    const plain = fresh();
    // The same stored level as the marked turn, so the pair differs only by the mark.
    await ran(plain);
    const run = vi.fn();
    const { client, cards } = await openCodeTurn(plain, run);

    await client.callTool({ name: 'probe_execute_write', arguments: {} });
    expect(run).toHaveBeenCalledOnce();
    expect(cards()).toHaveLength(0);
  });
});
