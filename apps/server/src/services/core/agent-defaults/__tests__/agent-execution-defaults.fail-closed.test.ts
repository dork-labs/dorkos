/**
 * Fail closed before the permission gate loads (T17c, #5326 ruling): the
 * agent-defaults reader slot is filled by the gate's module when it loads. Until
 * then a turn that starts is refused, never run at the defaults, so an agent's
 * own Files & commands stop cannot silently go missing.
 *
 * Each case imports a fresh module graph, so the gate has not loaded unless the
 * case loads it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeManifest } from '@dorkos/shared/manifest';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import '../../../../__tests__/setup/reaches-a-turn.js';

let dir: string;

beforeEach(async () => {
  vi.resetModules();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-defaults-fail-closed-'));
  await writeManifest(dir, {
    id: '01JKFA0C0SED00000000000000',
    name: 'early',
    description: '',
    runtime: 'claude-code',
    capabilities: [],
    behavior: { responseMode: 'always' },
    registeredAt: new Date().toISOString(),
    registeredBy: 'test',
    personaEnabled: true,
    mcpServers: [],
    permissions: { areas: {}, filesAndCommands: 'ask' },
  } as unknown as AgentManifest);
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('the agent-defaults reader before the permission gate loads', () => {
  it('refuses a turn that starts before the gate loads', async () => {
    // Purpose: fails if a launch before the gate's module loads runs at the
    // defaults (dropping the agent's own stop) instead of being refused.
    // The space's answer is set by hand: the real wiring would load the gate.
    const { PermissionGateNotLoadedError, readAgentExecutionDefaults } =
      await import('../agent-execution-defaults.js');
    const { setSpaceTurns, spaceTurns } = await import('@dorkos/shared/space-turn-port');
    setSpaceTurns({ ...spaceTurns(), executionDefaults: readAgentExecutionDefaults });
    const { resolveAgentLaunchLevel } =
      await import('../../../session/resolution/agent-launch-level.js');

    await expect(
      resolveAgentLaunchLevel({ agentPath: dir, capabilities: undefined })
    ).rejects.toBeInstanceOf(PermissionGateNotLoadedError);
  });

  it('reads the agent once the gate has loaded', async () => {
    // Purpose: fails if loading the gate does not fill the slot, so turns
    // would stay refused after boot.
    const { readAgentExecutionDefaults } = await import('../agent-execution-defaults.js');
    const gate = await import('../../capabilities/permission-enforcement.js');
    gate.resetPermissionGate();

    await expect(readAgentExecutionDefaults(dir)).resolves.toMatchObject({
      runtime: 'claude-code',
    });
  });

  it('still answers "no opinion" without an agent', async () => {
    // Purpose: fails if the refusal reached reads that have no agent to screen.
    const { readAgentExecutionDefaults } = await import('../agent-execution-defaults.js');

    await expect(readAgentExecutionDefaults(undefined)).resolves.toEqual({});
  });
});
