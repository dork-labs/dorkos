/**
 * Proof D4 for `session_start` as `chat.start_spin_off` (spec `computer-side-starts-alone` §8,
 * C9b): on both real servers it keeps its words, search hint, gate row and annotations, needs
 * the local token, drops an extra argument, and is hidden from the loopback runtimes; unwired it
 * refuses. Then Security's S2: only the in-session server's frozen facts name a calling chat, so
 * a caller cannot supply a chosen Full on `/invoke` or the external server; whether a card stood
 * is the gate's own view; an unmapped mode on another runtime does not widen. Then term 2.
 *
 * @module services/core/operator/agent-tools/__tests__/start-spin-off-d4
 */
import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createTestDb } from '@dorkos/test-utils/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { liveTurnFixture } from '../../../../connectors/principal/__tests__/runtime-tool-turn.fixture.js';
import { OPENCODE_CAPABILITIES } from '../../../../runtimes/opencode/runtime-constants.js';
import { clearTestHomes } from '../../../agent-identity/__tests__/agent-home-fixture.js';
import { RuntimeRegistry } from '../../../runtime-registry.js';
import { isFullLevel } from '../../../turn-power/full-autonomy.js';
import { noopLogger } from '@dorkos/shared/logger';
import type { PermissionConfigInput } from '@dorkos/shared/permissions';
import { composeDorkOsToolServer } from '../../../../../startup/agent-tool-reach/in-session-tools.js';
import { createExternalMcpServer } from '../../../mcp-server.js';
import {
  GUARDED_READ_ONLY_TOOL_NAMES,
  readOnlyMcpToolNamesOf,
} from '../../../external-mcp/tool-security.js';
import type { AgentToolDeps } from '../../../agent-tool-kit/agent-tool-kit.js';
import { ApprovalService } from '../../../approvals/index.js';
import { eventFanOut } from '../../../event-fan-out.js';
import { composeRegistry } from '../../../capabilities/registry.js';
import { invokeCapabilityAsMcpResult } from '../../../capabilities/mcp-projection.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../capabilities/tier-enforcement.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../../capabilities/permission-enforcement.js';
import type { AgentIdentity } from '../../../agent-identity/index.js';
import type { CoreToolReach } from '../core-tool-reach.js';
import { START_SPIN_OFF_TOOL_NAMES } from '../../../tool-names/tool-names.js';
import { registerClaudeCodeFacts } from '../../../../../startup/register-claude-code-facts.js';
import {
  START_SPIN_OFF_DESCRIPTION,
  chatStartSpinOffToolsDomain,
} from '../start-spin-off-capability.js';

// As boot does: the protected-folder check before the gate refuses every folder until then.
registerClaudeCodeFacts();

const AGENT: AgentIdentity = {
  agentPath: '/made-up/agents/wren',
  displayName: 'Wren',
  createdAt: '2026-11-01T00:00:00.000Z',
};
const INPUT = ['prompt', 'title', 'cwd', 'account', 'runtime', 'model', 'effort'].concat([
  'permissionMode',
  'seedContext',
  'agentPath',
  'reason',
  'reportBack',
  'claim',
  'startAnyway',
]);
/** A Full chat's frozen facts, which only the in-session server may hand in. */
const FULL_FACTS = Object.freeze({
  chosenFull: true,
  ceilinged: false,
  runtime: 'claude-code',
  runningMode: 'bypassPermissions',
  neverAsks: false,
});

/** A start that records who it was asked for, and answers as a started chat. */
const startSpinOff = vi.fn<CoreToolReach['startSpinOff']>(async () => ({
  content: [{ type: 'text' as const, text: JSON.stringify({ status: 'started' }) }],
}));

/** Tool deps whose start is the stub above, or with nothing wired. */
function deps(wired = true): AgentToolDeps {
  return {
    transcriptReader: { listSessions: async () => [] },
    defaultCwd: '/tmp/d4',
    dorkHome: '/tmp/d4-home',
    ...(wired ? { coreReach: { startSpinOff } } : {}),
  } as unknown as AgentToolDeps;
}

/** A registered tool, as the MCP SDK keeps it. */
interface Registered {
  description?: string;
  inputSchema?: { shape?: Record<string, unknown> };
  annotations?: Record<string, boolean>;
  _meta?: Record<string, unknown>;
  handler: (args: unknown, extra: unknown) => Promise<CallToolResult>;
}

const registered = (server: unknown) =>
  (server as { _registeredTools: Record<string, Registered> })._registeredTools;
const payloadOf = (result: CallToolResult) =>
  JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>;
const capability = chatStartSpinOffToolsDomain.capabilities[0]!;
const registry = (wired = true) =>
  composeRegistry([chatStartSpinOffToolsDomain], { logger: noopLogger, operatorDeps: deps(wired) });
/** The caller the capability resolved for the last start. */
const lastCaller = () => startSpinOff.mock.calls.at(-1)![2]();
const call = (context: Record<string, unknown>, args: Record<string, unknown> = {}) =>
  invokeCapabilityAsMcpResult(
    registry(),
    'chat.start_spin_off',
    { prompt: 'go', cwd: AGENT.agentPath, ...args },
    { identity: AGENT, ...context }
  );

const inSession = registered(composeDorkOsToolServer(deps()).instance);
const external = registered(createExternalMcpServer(deps()));

beforeEach(() => startSpinOff.mockClear());

describe('session_start (D4)', () => {
  it('keeps its audit name, tier, area, card title and card fields', () => {
    expect(capability.gateActionId).toBe('session_start');
    expect(capability.auditAction).toBe('mcp.session_start');
    expect([capability.tier, capability.area, capability.title]).toEqual([
      'act',
      'agents',
      'Start a spin-off chat',
    ]);
    expect(capability.approvalDisplayFields).toEqual([
      'cwd',
      'account',
      'permissionMode',
      'agentPath',
      'prompt',
    ]);
  });

  it('lists the same input plus approvalToken, its annotations, and needs the local token', () => {
    for (const server of [inSession, external]) {
      expect(Object.keys(server.session_start!.inputSchema?.shape ?? {}).sort()).toEqual(
        [...INPUT, 'approvalToken'].sort()
      );
    }
    expect(external.session_start!.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
    expect(readOnlyMcpToolNamesOf(chatStartSpinOffToolsDomain).has('session_start')).toBe(false);
    expect(GUARDED_READ_ONLY_TOOL_NAMES.has('session_start')).toBe(false);
  });

  it('drops an extra argument, refuses with nothing wired, and is hidden from the loopback runtimes', async () => {
    expect((await call({ mcpServer: 'external' }, { bogus: 1 })).isError).toBeFalsy();
    expect(startSpinOff.mock.calls[0]![1]).not.toHaveProperty('bogus');
    const unwired = await invokeCapabilityAsMcpResult(
      registry(false),
      'chat.start_spin_off',
      { prompt: 'go', cwd: AGENT.agentPath },
      { identity: AGENT }
    );
    expect(payloadOf(unwired)).toMatchObject({ code: 'CORE_UNWIRED' });
    const read = (path: string) =>
      fs.readFileSync(new URL(`../../../../../startup/${path}`, import.meta.url), 'utf8');
    expect(START_SPIN_OFF_TOOL_NAMES).toEqual(['session_start']);
    expect(read('agent-tool-reach/loopback-hidden-tools.ts')).toContain(
      '...START_SPIN_OFF_TOOL_NAMES,'
    );
  });
});

describe('only the in-session server names a calling chat (Security S2)', () => {
  it('pins a native start to the registered parent and applied level until handover', async () => {
    const f = await liveTurnFixture();
    try {
      const runtimes = new RuntimeRegistry();
      const runtime = new FakeAgentRuntime('opencode');
      runtime.getCapabilities.mockReturnValue(OPENCODE_CAPABILITIES);
      runtimes.register(runtime);
      const native = composeRegistry([chatStartSpinOffToolsDomain], {
        logger: noopLogger,
        operatorDeps: { ...deps(), runtimeRegistry: runtimes },
        spinOffTurn: { resolve: f.service.resolveToolTurn.bind(f.service), isFullLevel },
      });
      const start = () =>
        invokeCapabilityAsMcpResult(
          native,
          'chat.start_spin_off',
          { prompt: 'Summarize the draft', cwd: f.home },
          {
            mcpServer: 'in-session',
            identity: { ...AGENT, agentPath: f.home },
            serverPrincipal: f.principal,
            sessionId: f.input.canonicalSessionId,
          }
        );
      const facts = { ...f.facts!, effectiveMode: 'acceptEdits', chosenMode: 'bypassPermissions' };
      f.facts = facts;
      expect(payloadOf(await start())).toEqual({ status: 'started' });
      const caller = lastCaller()!;
      expect(caller).toMatchObject({
        agentPath: f.home,
        sessionId: f.input.canonicalSessionId,
        runtime: 'opencode',
        permissionMode: 'acceptEdits',
        chosenFull: true,
      });
      await caller.assertCurrent!();
      f.facts = { ...facts, effectiveMode: 'default' };
      await expect(caller.assertCurrent!()).rejects.toMatchObject({
        code: 'CALLER_CONTEXT_UNAVAILABLE',
      });
      f.facts = { ...facts, effectiveMode: undefined };
      expect(payloadOf(await start()).code).toBe('CALLER_CONTEXT_UNAVAILABLE');
      f.facts = facts;
      f.abort.abort();
      expect(payloadOf(await start()).code).toBe('CALLER_CONTEXT_UNAVAILABLE');
      expect(startSpinOff).toHaveBeenCalledTimes(1);
    } finally {
      f.db.$client.close();
      clearTestHomes();
    }
  });

  it('in session: the frozen facts name the chat, its runtime and its level', async () => {
    await call({ mcpServer: 'in-session', sessionId: 'ses-a', sessionTurnFacts: FULL_FACTS });
    expect(lastCaller()).toMatchObject({
      agentPath: AGENT.agentPath,
      sessionId: 'ses-a',
      runtime: 'claude-code',
      permissionMode: 'bypassPermissions',
      chosenFull: true,
    });
  });

  it.each([
    ['the external server', { mcpServer: 'external' }],
    ['/invoke and dorkos call', { retryChannel: 'http-header' }],
  ])('%s: a supplied chosen Full and chat are never read', async (_surface, surface) => {
    await call(
      { ...surface, sessionId: 'ses-a', sessionTurnFacts: FULL_FACTS },
      { chosenFull: true, sessionTurnFacts: FULL_FACTS }
    );
    const caller = lastCaller()!;
    expect(caller.agentPath).toBe(AGENT.agentPath);
    for (const key of ['chosenFull', 'sessionId', 'permissionMode', 'runtime', 'neverAsks']) {
      expect(caller, key).not.toHaveProperty(key);
    }
  });

  it('an identity presented but not verified is no caller: refused, never widened', async () => {
    await invokeCapabilityAsMcpResult(
      registry(),
      'chat.start_spin_off',
      { prompt: 'go', cwd: AGENT.agentPath },
      {
        agentIdentityPresented: true,
        mcpServer: 'in-session',
        sessionTurnFacts: FULL_FACTS,
      }
    );
    expect(lastCaller()).toBeUndefined();
  });
});

describe('a stored old-name setting decides the call as the hand gate did (term 2, S2c)', () => {
  let config: PermissionConfigInput;

  beforeEach(() => {
    config = { preset: 'trusted', defaults: { areas: {}, actions: {} } };
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
    initPermissionGate({ readConfig: () => config });
  });

  afterEach(() => {
    resetCapabilityTierGate();
    resetPermissionGate();
    vi.restoreAllMocks();
  });

  it.each(['in-session', 'external'] as const)(
    'on %s: a stored Blocked blocks and a stored Ask asks, and nothing starts',
    async (server) => {
      config.defaults.actions.session_start = 'blocked';
      expect(payloadOf(await call({ mcpServer: server }))).toMatchObject({
        capabilityId: 'session_start',
        reason: 'permission_blocked',
      });
      config.defaults.actions.session_start = 'ask';
      expect(payloadOf(await call({ mcpServer: server }))).toMatchObject({
        status: 'approval_required',
        capabilityId: 'session_start',
        capabilityTitle: 'Start a spin-off chat',
      });
      expect(startSpinOff).not.toHaveBeenCalled();
    }
  );

  it('the start reads whether a card stood from the gate, not a second look', async () => {
    await call({ mcpServer: 'in-session', sessionTurnFacts: FULL_FACTS });
    expect(lastCaller()).toMatchObject({ raisedCard: false });
  });
});
