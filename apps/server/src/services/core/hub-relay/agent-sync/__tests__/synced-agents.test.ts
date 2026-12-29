/**
 * @vitest-environment node
 *
 * Which agent a run from a computer may name (spec `space-computer-contract`
 * §6.2, W11; Security's claim rule), on the real placements: each of
 * `agentId` and `folderAgentId` is kept only for an agent synced to that
 * computer by the home's own record, and never because the computer reported
 * holding it.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import { PlacementSync } from '../../../../space-computers/placement-sync.js';
import { SpaceComputerStore } from '../../../../space-computers/record-store.js';
import { AgentSync, type AgentSyncPorts } from '../agent-sync.js';
import { SyncedAgents } from '../synced-agents.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const PATHS = { homePath: '/data/agent-computer/agents/a/home', deskPath: '/data/a/desk' };

let db: Db;
let placements: PlacementSync;
let synced: SyncedAgents;
let h1: string;
let h2: string;

function place(agentId: string, hostId: string): void {
  placements.place(agentId, hostId, '2026-12-01T00:00:00.000Z');
}

/** Place and sync, as an acknowledged put leaves it. */
function syncTo(agentId: string, hostId: string): void {
  place(agentId, hostId);
  placements.beginSync(hostId, agentId, 1);
  placements.synced(hostId, agentId, 1, PATHS);
}

beforeEach(() => {
  db = createTestDb();
  const store = new SpaceComputerStore(db);
  const linked = (channel: string) =>
    store.createLinked({
      channelComputerId: channel,
      name: channel,
      kind: 'added',
      cloudComputerId: null,
      linkedBy: null,
      made: 'linked',
    }).id;
  h1 = linked('computer-1');
  h2 = linked('computer-2');
  placements = new PlacementSync(db);
  synced = new SyncedAgents(placements);
});

describe.each(['agentId', 'folderAgentId'] as const)('a run claiming %s', (field) => {
  const claim = (hostId: string, agentId: string) =>
    synced.claim(hostId, { [field]: agentId })[field];

  it('is kept for an agent synced to that computer', () => {
    syncTo(AGENT, h1);
    expect(claim(h1, AGENT)).toBe(AGENT);
  });

  it('is refused while the put is unanswered', () => {
    place(AGENT, h1);
    placements.beginSync(h1, AGENT, 1);
    expect(claim(h1, AGENT)).toBeNull();
  });

  it('is refused for an agent synced only to another computer', () => {
    syncTo(AGENT, h2);
    expect(claim(h1, AGENT)).toBeNull();
    expect(claim(h2, AGENT)).toBe(AGENT);
  });

  it('is refused on the new computer after a move, until that computer answers', () => {
    syncTo(AGENT, h1);
    place(AGENT, h2);
    expect(claim(h2, AGENT)).toBeNull();
    expect(claim(h1, AGENT)).toBeNull();
  });

  it('is refused for an agent placed nowhere', () => {
    expect(claim(h1, AGENT)).toBeNull();
  });

  it('is refused from the moment a remove begins', () => {
    syncTo(AGENT, h1);
    placements.leaving(h1, AGENT);
    expect(claim(h1, AGENT)).toBeNull();
  });

  it('is refused for an id that is not a ULID', () => {
    syncTo('scout', h1);
    expect(claim(h1, 'scout')).toBeNull();
  });
});

describe('the computer’s own report', () => {
  it('never grants a claim', () => {
    place(AGENT, h1);
    // The computer says it holds the agent's facts; the home never acknowledged a put.
    const ports: AgentSyncPorts = {
      placements,
      hostOf: () => h1,
      channelOf: () => 'computer-1',
      channel: () => null,
      leaving: () => false,
      reported: () => ({ facts: [{ agentId: AGENT, version: 7 }], factsMore: false }),
      facts: async () => null,
    };
    const sync = new AgentSync(ports);
    sync.reportApplied('computer-1');
    expect(sync.claim(h1, { agentId: AGENT, folderAgentId: AGENT })).toEqual({
      agentId: null,
      folderAgentId: null,
    });
  });
});
