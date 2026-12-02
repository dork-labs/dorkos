/**
 * What the executor tests share: made-up agent ids, which are ULIDs because the
 * wire carries ULIDs only (DOR-5604), and a minimal registry entry.
 */
import type { AgentRegistryEntry } from '@dorkos/mesh';

/** Made-up agent ids. */
export const ID = { a01: '01JQXYZAGENT0100000000000A', a42: '01JQXYZAGENT4200000000000A' } as const;

/** Create a minimal AgentRegistryEntry for testing. */
export function makeAgent(overrides: Partial<AgentRegistryEntry> = {}): AgentRegistryEntry {
  return {
    workspace: { mode: 'home' },
    id: ID.a01,
    name: 'Test Agent',
    description: 'A test agent',
    runtime: 'claude-code' as AgentRegistryEntry['runtime'],
    capabilities: ['code-review'],
    behavior: { responseMode: 'always' },
    personaEnabled: true,
    namespace: 'default',
    registeredAt: '2026-01-01T00:00:00Z',
    registeredBy: 'mesh',
    projectPath: '/projects/test',
    scanRoot: '/projects',
    mcpServers: [],
    ...overrides,
  };
}
