/**
 * An agent with no chat that asks for a level above its own is refused before the permission gate,
 * so no card asks a person to allow a start that could not run (DOR-5325). `session_start` is set
 * to Ask against a real `ApprovalService`; a start within the level still raises its card, which
 * proves the gate would have asked.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PermissionStop } from '@dorkos/shared/agent-runtime';
import { noopLogger } from '@dorkos/shared/logger';
import { writeManifest } from '@dorkos/shared/manifest';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { initBoundary } from '../../../../../lib/boundary.js';
import { createCoreToolReach } from '../../../../../startup/agent-tool-reach/core-tool-reach.js';
import { registerClaudeCodeFacts } from '../../../../../startup/register-claude-code-facts.js';
import type { AgentToolDeps } from '../../../../core/agent-tool-kit/agent-tool-kit.js';
import { ApprovalService } from '../../../../core/approvals/index.js';
import {
  composeRegistry,
  initCapabilityTierGate,
  initPermissionGate,
  resetCapabilityTierGate,
  resetPermissionGate,
} from '../../../../core/capabilities/index.js';
import { invokeCapabilityAsMcpResult } from '../../../../core/capabilities/mcp-projection.js';
import type { CapabilityInvocationContext } from '../../../../core/capabilities/registry.js';
import { chatStartSpinOffToolsDomain } from '../../../../core/operator/agent-tools/start-spin-off-capability.js';
import { runtimeRegistry } from '../../../../core/runtime-registry.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';

// Unregistered, the protected-folder check refuses every folder (DOR-4928).
registerClaudeCodeFacts();

let root: string;
let home: string;
let approvals: ApprovalService;

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dor5325-card-')));
  home = path.join(root, 'scout');
  fs.mkdirSync(home);
  await writeManifest(home, {
    workspace: { mode: 'home' },
    id: '01JQXYZAGENTDEFAV1TSF1XTVR',
    name: 'scout',
    description: '',
    runtime: 'claude-code',
    capabilities: [],
    behavior: { responseMode: 'always' },
    registeredAt: '2026-12-27T00:00:00.000Z',
    registeredBy: 'test',
    personaEnabled: true,
    mcpServers: [],
  });
  await initBoundary(root);
  const claude = new FakeAgentRuntime('claude-code');
  claude.getCapabilities.mockReturnValue(CLAUDE_CODE_CAPABILITIES);
  runtimeRegistry.register(claude);
  approvals = new ApprovalService(createTestDb());
  initCapabilityTierGate({ approvals });
});

afterEach(() => {
  resetCapabilityTierGate();
  resetPermissionGate();
  fs.rmSync(root, { recursive: true, force: true });
});

/** `session_start` at Ask, for Scout, whose own Files & commands level is `stop`. */
async function start(
  stop: PermissionStop | undefined,
  permissionMode: string | undefined,
  context: Partial<CapabilityInvocationContext> = { mcpServer: 'external' }
): Promise<Record<string, unknown>> {
  initPermissionGate({
    readConfig: () => ({
      preset: 'trusted',
      defaults: { areas: {}, actions: { session_start: 'ask' } },
    }),
    readAgentPermissions: async () => (stop ? { filesAndCommands: stop } : undefined),
    personSetFilesAndCommands: () => null,
  });
  const operatorDeps = {
    meshCore: {
      listWithPaths: () => [{ id: 'scout-id', name: 'scout', projectPath: home }],
    },
    coreReach: createCoreToolReach(),
  } as unknown as AgentToolDeps;
  const registry = composeRegistry([chatStartSpinOffToolsDomain], {
    logger: noopLogger,
    operatorDeps,
  });
  const args = {
    prompt: 'x',
    cwd: home,
    runtime: 'claude-code',
    ...(permissionMode ? { permissionMode } : {}),
  };
  const answer = await invokeCapabilityAsMcpResult(registry, 'chat.start_spin_off', args, {
    identity: { agentPath: home, displayName: 'Scout', createdAt: '2026-12-27T00:00:00.000Z' },
    ...context,
  });
  return JSON.parse((answer.content[0] as { text: string }).text) as Record<string, unknown>;
}

describe('a start with no chat, at Ask', () => {
  it.each([
    ['no level set', undefined, 'default'],
    ['Ask first', 'ask', 'acceptEdits'],
  ] as const)('above %s is refused with no card', async (_name, stop, mode) => {
    expect(await start(stop, mode)).toMatchObject({ code: 'ABOVE_YOUR_LEVEL' });
    expect(approvals.listPending()).toHaveLength(0);
  });

  it.each([
    ['no level set, none asked for', undefined, undefined],
    ['Ask first, asked for by name', 'ask', 'default'],
  ] as const)('within its level (%s) raises its card', async (_name, stop, mode) => {
    expect(await start(stop, mode)).toMatchObject({ status: 'approval_required' });
    expect(approvals.listPending()).toHaveLength(1);
  });
});

it('a start from a chat is not held to the level of an agent with none', async () => {
  const answer = await start('ask', 'acceptEdits', {
    mcpServer: 'in-session',
    sessionId: 'chat-1',
    sessionTurnFacts: { runtime: 'claude-code', runningMode: 'acceptEdits' },
  } as Partial<CapabilityInvocationContext>);
  expect(answer.code).not.toBe('ABOVE_YOUR_LEVEL');
  expect(approvals.listPending()).toHaveLength(1);
});
