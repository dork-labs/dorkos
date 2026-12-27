/**
 * A remote start's prompt blocks as startup builds them (spec
 * `space-computer-contract` §5.2, W15; Security's Should on #6211): the
 * agent's manifest the home's facts port reads reaches the block builder, so
 * `conventions.memory: false` sends no memory, as a Mac's turn renders none,
 * and an agent the port cannot read sends none either.
 */
import { describe, expect, it } from 'vitest';
import type { AgentFacts, AgentHome } from '@dorkos/shared/agent-facts';
import { remoteStartBlocks } from '../remote-hand-over.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const HOME = '/agents/agent-1' as AgentHome;
const HERE = 'computer-1';

/** The home's facts port, with the agent's manifest as given. */
function factsWith(manifest: Record<string, unknown> | null) {
  return {
    get: async () =>
      manifest === null ? null : ({ home: HOME, manifest } as unknown as AgentFacts),
    memorySnapshot: async () =>
      ({ status: 'present', content: '- a note', bytes: 8, truncated: false }) as const,
    memoryNotesLine: async () => '',
    taskAppend: () => '',
    renderDocEvents: () => '',
    unmarkedTurnClause: () => 'carries no outsider mark',
  };
}

const blocksFor = (manifest: Record<string, unknown> | null) =>
  remoteStartBlocks(factsWith(manifest), {
    request: { agentId: AGENT },
    computerId: HERE,
    placement: () => HERE,
  });

describe('a remote start’s blocks, from the home’s facts port', () => {
  it('carries the memory for an agent whose manifest leaves it on', async () => {
    expect((await blocksFor({ conventions: { memory: true } })).memory).toBeDefined();
    expect((await blocksFor({})).memory).toBeDefined();
  });

  it('carries no memory when the manifest turns it off, or the agent cannot be read', async () => {
    expect((await blocksFor({ conventions: { memory: false } })).memory).toBeUndefined();
    expect((await blocksFor(null)).memory).toBeUndefined();
  });
});
