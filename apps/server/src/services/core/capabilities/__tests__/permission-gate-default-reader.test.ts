/**
 * Before the permission gate is wired, it reads no agent's own settings
 * (review D1): the wired reader is the only one that narrows an arriving
 * agent's unscreened folder settings, so a turn started early in boot must
 * follow the defaults rather than whatever a folder's file says.
 */
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeManifest } from '@dorkos/shared/manifest';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import {
  initPermissionGate,
  permissionGateSources,
  resetPermissionGate,
} from '../permission-enforcement.js';
import {
  agentHeldAsArrival,
  agentInheritsLevel,
  readAgentExecutionDefaults,
} from '../../../session/resolution/resolve-session-defaults.js';

const dirs: string[] = [];
afterEach(async () => {
  resetPermissionGate();
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

describe('the permission gate before it is wired', () => {
  it("reads no agent's own settings, so a pending agent's file cannot start it at autonomy", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gate-default-'));
    dirs.push(dir);
    await writeManifest(dir, {
      id: '01JKGATEDEFAV1T00000000000',
      name: 'early',
      description: '',
      runtime: 'claude-code',
      capabilities: [],
      behavior: { responseMode: 'always' },
      registeredAt: new Date().toISOString(),
      registeredBy: 'test',
      personaEnabled: true,
      mcpServers: [],
      permissions: { areas: { rooms: 'allowed' }, filesAndCommands: 'autonomy' },
    } as unknown as AgentManifest);
    resetPermissionGate();

    expect(await permissionGateSources().readAgentPermissions(dir)).toBeUndefined();
    expect((await readAgentExecutionDefaults(dir)).filesAndCommands).toBeUndefined();
  });

  it('reads every agent as a held arrival, so an inherited Full opens no folder (DOR-5746)', () => {
    resetPermissionGate();
    expect(agentHeldAsArrival('/agents/early')).toBe(true);
  });
});

describe('agentInheritsLevel (DOR-5746)', () => {
  const agentDir = async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gate-inherits-'));
    dirs.push(dir);
    await writeManifest(dir, {
      id: '01JKGATEXNHERT00000000000A',
      name: 'heir',
      description: '',
      runtime: 'claude-code',
      capabilities: [],
      behavior: { responseMode: 'always' },
      registeredAt: new Date().toISOString(),
      registeredBy: 'test',
      personaEnabled: true,
      mcpServers: [],
    } as unknown as AgentManifest);
    return dir;
  };

  it('is true for a screened agent with no level of its own', async () => {
    const dir = await agentDir();
    initPermissionGate({ arrivalPending: () => false, readAgentPermissions: async () => ({}) });
    expect(await agentInheritsLevel(dir)).toBe(true);
  });

  it('is false when its own level cannot be read, though the lenient reader says none', async () => {
    const dir = await agentDir();
    initPermissionGate({
      arrivalPending: () => false,
      readAgentPermissions: async () => {
        throw new Error('person-set record unreadable');
      },
    });
    expect((await readAgentExecutionDefaults(dir)).filesAndCommands).toBeUndefined();
    expect(await agentInheritsLevel(dir)).toBe(false);
  });

  it('is false for an arrival, an agent with its own level, and a folder with no agent file', async () => {
    const dir = await agentDir();
    initPermissionGate({ arrivalPending: () => true, readAgentPermissions: async () => ({}) });
    expect(await agentInheritsLevel(dir)).toBe(false);
    initPermissionGate({
      arrivalPending: () => false,
      readAgentPermissions: async () => ({ filesAndCommands: 'act' }),
    });
    expect(await agentInheritsLevel(dir)).toBe(false);
    initPermissionGate({ arrivalPending: () => false, readAgentPermissions: async () => ({}) });
    expect(await agentInheritsLevel(path.join(dir, 'not-an-agent'))).toBe(false);
  });
});

describe('the arrival check once wired', () => {
  it("answers the gate's arrival record, and a check that throws reads as held", () => {
    initPermissionGate({ arrivalPending: (agentPath) => agentPath === '/agents/new' });
    expect(agentHeldAsArrival('/agents/new')).toBe(true);
    expect(agentHeldAsArrival('/agents/screened')).toBe(false);
    initPermissionGate({
      arrivalPending: () => {
        throw new Error('record unreadable');
      },
    });
    expect(agentHeldAsArrival('/agents/screened')).toBe(true);
  });
});
