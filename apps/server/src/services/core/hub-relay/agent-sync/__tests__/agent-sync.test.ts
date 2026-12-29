/**
 * @vitest-environment node
 *
 * The home's sync of its agents' facts (spec `space-computer-contract` §5.5,
 * W11) on the real placements, with the computer's connection faked at its
 * edge: the put is built from the allow list alone, a cut status list only
 * ever causes a put, a home restart sends each placed agent once more at a new
 * version, at most four syncs go to one computer at once and one per agent,
 * and an answer that arrives after a move writes nothing.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import {
  AGENTS_SYNC_IDENTITY_FILES,
  AGENTS_SYNC_NEVER_FIELDS,
  type AgentsSyncFactsPut,
  type AgentsSyncRequest,
} from '@dorkos/shared/wire/agents';
import { PlacementSync } from '../../../../space-computers/placement-sync.js';
import { SpaceComputerStore } from '../../../../space-computers/record-store.js';
import { AGENT_IDENTITY_FILES } from '../../../agent-identity/facts/index.js';
import { AgentSync, putOf, type AgentSyncChannel, type AgentSyncPorts } from '../agent-sync.js';

const A = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const COMPUTER = 'computer-1';

let db: Db;
let placements: PlacementSync;
let h1: string;
let h2: string;
let sent: AgentsSyncRequest[];
let answer: (request: AgentsSyncRequest) => Promise<unknown>;
let report: { facts: { agentId: string; version: number }[]; factsMore: boolean } | null;
/** What the faked computer holds, as each request reaches it. */
let holds: Set<string>;
/** The agents the home counts as leaving `h1`, and whether that computer is away. */
let leaving: Set<string>;
let away: boolean;

/** The computer's connection, faked at the wire: it answers each request with `answer`. */
const channel: AgentSyncChannel = {
  agreedFeatures: ['agents.sync', 'agents.sync.facts'],
  bootId: 'boot-1',
  syncAgent: async (request) => {
    sent.push(request);
    if ('remove' in request) holds.delete(request.agentId);
    else holds.add(request.agentId);
    const body = await answer(request);
    return { ok: true, body: body as { agentId: string } };
  },
};

const folders = (agentId: string) => ({
  agentId,
  homePath: `/c/agents/${agentId}/home`,
  deskPath: `/c/agents/${agentId}/desk`,
});

function place(agentId: string, hostId: string): void {
  placements.place(agentId, hostId, '2026-12-01T00:00:00.000Z');
}

const ports = (): AgentSyncPorts => ({
  placements,
  hostOf: (computerId) => (computerId === COMPUTER ? h1 : null),
  channelOf: (hostId) => (hostId === h1 ? COMPUTER : null),
  channel: () => (away ? null : channel),
  reported: () => report,
  leaving: (agentId, hostId) => hostId === h1 && leaving.has(agentId),
  facts: async (agentId) => ({
    manifest: { id: agentId, name: 'scout', runtime: 'claude-code' },
    files: [],
    packages: [],
    authorId: null,
  }),
});

/** Let every queued sync run: until no more requests go out. */
async function drain(): Promise<void> {
  let before = -1;
  while (before !== sent.length) {
    before = sent.length;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

beforeEach(() => {
  db = createTestDb();
  const store = new SpaceComputerStore(db);
  const linked = (channelId: string) =>
    store.createLinked({
      channelComputerId: channelId,
      name: channelId,
      kind: 'added',
      cloudComputerId: null,
      linkedBy: null,
      made: 'linked',
    }).id;
  h1 = linked(COMPUTER);
  h2 = linked('computer-2');
  placements = new PlacementSync(db);
  sent = [];
  holds = new Set();
  leaving = new Set();
  away = false;
  answer = async (request) =>
    'remove' in request ? { agentId: request.agentId } : folders(request.agentId);
  report = null;
});

describe('the put', () => {
  it('carries only the allow list, whatever the agent’s manifest holds', () => {
    const manifest: Record<string, unknown> = {
      id: A,
      name: 'scout',
      displayName: 'Scout',
      description: 'Finds things.',
      runtime: 'claude-code',
      model: 'opus',
      effort: 'high',
      persona: 'Kind.',
      personaEnabled: true,
      color: '#fff',
      icon: 'x',
      registeredAt: '2026-01-01T00:00:00.000Z',
      registeredBy: 'dorkos-ui',
    };
    for (const field of AGENTS_SYNC_NEVER_FIELDS) manifest[field] = { anything: true };
    const put = putOf(A, 1, { manifest, files: [], packages: [], authorId: 'author-1' });
    expect(put.manifest).toEqual({
      id: A,
      name: 'scout',
      displayName: 'Scout',
      description: 'Finds things.',
      runtime: 'claude-code',
      model: 'opus',
      effort: 'high',
      persona: 'Kind.',
      personaEnabled: true,
    });
    for (const field of AGENTS_SYNC_NEVER_FIELDS) {
      expect(Object.keys(put.manifest)).not.toContain(field);
      expect(Object.keys(put)).not.toContain(field);
    }
  });

  it('carries only the identity files the home reads, by the allow list’s names', () => {
    expect([...AGENTS_SYNC_IDENTITY_FILES]).toEqual([...AGENT_IDENTITY_FILES]);
    const put = putOf(A, 1, {
      manifest: { name: 'scout', runtime: 'claude-code' },
      files: [
        { name: 'SOUL.md', text: 'Kind.' },
        { name: 'NOTES.md', text: 'Not an identity file.' },
      ],
      packages: [],
      authorId: null,
    });
    expect(put.files).toEqual([{ name: 'SOUL.md', text: 'Kind.' }]);
  });

  it('names a package by its files’ hash and an exact commit only', () => {
    const contentHash = `sha256:${'b'.repeat(64)}`;
    const pinned = { name: 'notes', version: '1.2.0', contentHash, commit: 'c'.repeat(40) };
    const loose = { name: 'tasks', version: '2.0.0', contentHash, source: 'latest' };
    const put = putOf(A, 1, {
      manifest: { name: 'scout', runtime: 'claude-code' },
      files: [],
      packages: [pinned, loose],
      authorId: null,
    });
    expect(put.packages).toEqual([pinned, { name: 'tasks', version: '2.0.0', contentHash }]);
  });

  it('leaves out a value of the wrong kind and names the minted id', () => {
    const put = putOf(A, 1, {
      manifest: { id: 'scout', name: 'scout', runtime: 'claude-code', effort: 'ludicrous' },
      files: [],
      packages: [],
      authorId: null,
    });
    expect(put.manifest).toEqual({ id: A, name: 'scout', runtime: 'claude-code' });
  });
});

describe('AgentSync', () => {
  it('sends a placed agent left out of a cut list again, at the same version, and removes nothing', async () => {
    place(A, h1);
    const sync = new AgentSync(ports());
    await sync.sync(h1, A);
    const full = Array.from({ length: 256 }, (_, i) => ({
      agentId: `01KJXYKJYW4N8QGQ5W4G${String(i).padStart(6, '0')}`,
      version: 1,
    }));
    // Every listed agent is placed there too, so only A's absence is in question.
    for (const one of full) place(one.agentId, h1);
    report = { facts: full, factsMore: true };
    sent = [];
    sync.reportApplied(COMPUTER);
    await drain();
    const forA = sent.filter((one) => one.agentId === A);
    expect(forA).toEqual([expect.objectContaining({ factsVersion: 1 })]);
    expect(sent.some((one) => 'remove' in one)).toBe(false);
  });

  it('after a home restart sends each placed agent once more, at a new version', async () => {
    place(A, h1);
    await new AgentSync(ports()).sync(h1, A);
    report = { facts: [{ agentId: A, version: 1 }], factsMore: false };
    const restarted = new AgentSync(ports());
    sent = [];
    restarted.reportApplied(COMPUTER);
    await drain();
    expect(sent).toEqual([expect.objectContaining({ agentId: A, factsVersion: 2 })]);
    report = { facts: [{ agentId: A, version: 2 }], factsMore: false };
    restarted.reportApplied(COMPUTER);
    await drain();
    expect(sent).toHaveLength(1);
  });

  it('runs at most four syncs at once for one computer, and one per agent', async () => {
    const ids = Array.from({ length: 6 }, (_, i) => `01KJXYKJYW4N8QGQ5W4GB6YC0${i}`);
    for (const id of ids) place(id, h1);
    const release: (() => void)[] = [];
    answer = (request) =>
      new Promise((resolve) => release.push(() => resolve(folders(request.agentId))));
    const sync = new AgentSync(ports());
    const all = [...ids.map((id) => sync.sync(h1, id)), sync.sync(h1, ids[0]!)];
    await drain();
    expect(sent).toHaveLength(4);
    expect(new Set(sent.map((one) => one.agentId)).size).toBe(4);
    while (release.length > 0) {
      release.shift()!();
      await drain();
    }
    await Promise.all(all);
    expect(sent.map((one) => one.agentId).sort()).toEqual([...ids].sort());
  });

  it('records nothing from a put in flight when the agent is removed, and the computer keeps no copy', async () => {
    place(A, h1);
    let deliver!: () => void;
    answer = (request) =>
      'remove' in request
        ? Promise.resolve({ agentId: request.agentId })
        : new Promise((resolve) => (deliver = () => resolve(folders(request.agentId))));
    const sync = new AgentSync(ports());
    const putting = sync.sync(h1, A);
    await drain();
    const removing = sync.remove(h1, A);
    expect(sync.claim(h1, { agentId: A }).agentId).toBeNull();
    deliver();
    expect((await putting).kind).toBe('not_placed');
    expect(await removing).toEqual({ kind: 'removed' });
    expect(placements.placement(A)?.homePath).toBeNull();
    expect(sync.claim(h1, { agentId: A }).agentId).toBeNull();
    expect(holds.has(A)).toBe(false);
  });

  it('never sends a put queued at the cap when the agent is removed', async () => {
    const others = Array.from({ length: 4 }, (_, i) => `01KJXYKJYW4N8QGQ5W4GB6YD0${i}`);
    for (const id of [...others, A]) place(id, h1);
    const release: (() => void)[] = [];
    answer = (request) =>
      'remove' in request
        ? Promise.resolve({ agentId: request.agentId })
        : new Promise((resolve) => release.push(() => resolve(folders(request.agentId))));
    const sync = new AgentSync(ports());
    const all = [...others, A].map((id) => sync.sync(h1, id));
    await drain();
    expect(sent.map((one) => one.agentId)).not.toContain(A);
    const removing = sync.remove(h1, A);
    while (release.length > 0) {
      release.shift()!();
      await drain();
    }
    await Promise.all([...all, removing]);
    expect(sent.filter((one) => one.agentId === A)).toEqual([
      { op: 'agents.sync', agentId: A, remove: true },
    ]);
    expect(placements.placement(A)?.homePath).toBeNull();
    expect(sync.claim(h1, { agentId: A }).agentId).toBeNull();
    expect(holds.has(A)).toBe(false);
  });

  it('says a put of the wrong shape is malformed, and sends nothing', async () => {
    place(A, h1);
    const wrong = {
      ...ports(),
      facts: async () => ({
        manifest: { name: 'scout', runtime: 'Claude Code' },
        files: [],
        packages: [],
        authorId: null,
      }),
    };
    expect(await new AgentSync(wrong).sync(h1, A)).toEqual({
      kind: 'skipped',
      reason: 'malformed',
    });
    expect(sent).toEqual([]);
  });

  it('never takes a version from the computer: one near the limit moves nothing and wedges nothing', async () => {
    place(A, h1);
    const sync = new AgentSync(ports());
    await sync.sync(h1, A);
    report = { facts: [{ agentId: A, version: Number.MAX_SAFE_INTEGER }], factsMore: false };
    sent = [];
    sync.reportApplied(COMPUTER);
    await drain();
    expect(sent).toEqual([expect.objectContaining({ agentId: A, factsVersion: 1 })]);
    expect(placements.placement(A)?.factsVersion).toBe(1);
  });

  it('writes nothing for an answer that arrives after the agent moved', async () => {
    place(A, h1);
    let deliver!: () => void;
    answer = (request) =>
      new Promise((resolve) => (deliver = () => resolve(folders(request.agentId))));
    const sync = new AgentSync(ports());
    const outcome = sync.sync(h1, A);
    await drain();
    place(A, h2);
    deliver();
    expect(await outcome).toEqual({ kind: 'not_placed' });
    expect(placements.placement(A)).toMatchObject({ hostId: h2, homePath: null });
    expect(sync.claim(h1, { agentId: A }).agentId).toBeNull();
  });

  it.each(['the same home', 'a restarted home'])(
    'removes an agent unregistered while its computer was away at its next status, on %s, and never puts it back',
    async (which) => {
      place(A, h1);
      const first = new AgentSync(ports());
      await first.sync(h1, A);
      away = true;
      leaving.add(A);
      first.agentRemoved(A);
      await drain();
      away = false;
      sent = [];
      report = { facts: [{ agentId: A, version: 1 }], factsMore: false };
      const sync = which === 'the same home' ? first : new AgentSync(ports());
      sync.reportApplied(COMPUTER);
      sync.agentChanged(A);
      await drain();
      expect(sent).toEqual([{ op: 'agents.sync', agentId: A, remove: true }]);
      expect(holds.has(A)).toBe(false);
    }
  );

  it('sends an agent registered again to its computer, at a new version', async () => {
    place(A, h1);
    const sync = new AgentSync(ports());
    await sync.sync(h1, A);
    leaving.add(A);
    sync.agentRemoved(A);
    await drain();
    leaving.delete(A);
    sent = [];
    sync.agentRegistered(A);
    await drain();
    expect(sent).toEqual([expect.objectContaining({ agentId: A, manifest: expect.anything() })]);
    expect((sent[0] as AgentsSyncFactsPut).factsVersion).toBeGreaterThan(1);
    expect(sync.claim(h1, { agentId: A }).agentId).toBe(A);
  });

  it('records nothing from a put in flight when the agent starts to leave (W18)', async () => {
    place(A, h1);
    let deliver!: () => void;
    answer = (request) =>
      new Promise((resolve) => (deliver = () => resolve(folders(request.agentId))));
    const sync = new AgentSync(ports());
    const putting = sync.sync(h1, A);
    await drain();
    leaving.add(A);
    deliver();
    expect(await putting).toEqual({ kind: 'not_placed' });
    expect(placements.placement(A)?.homePath).toBeNull();
  });

  it('names the boot that gave up the lease only on the connection that is still live (W18)', async () => {
    place(A, h1);
    answer = async (request) => ({ agentId: request.agentId, released: true });
    const sync = new AgentSync(ports());
    expect(await sync.remove(h1, A)).toEqual({ kind: 'removed', releasedBy: 'boot-1' });
    answer = async (request) => ({ agentId: request.agentId, released: false });
    expect(await sync.remove(h1, A)).toEqual({ kind: 'removed' });
    answer = async (request) => {
      away = true;
      return { agentId: request.agentId, released: true };
    };
    expect(await sync.remove(h1, A)).toEqual({ kind: 'removed' });
  });

  it('never sends a put without facts or with fields the allow list does not name', async () => {
    place(A, h1);
    await new AgentSync(ports()).sync(h1, A);
    const put = sent[0] as AgentsSyncFactsPut;
    expect(put.factsVersion).toBe(1);
    expect(Object.keys(put).sort()).toEqual(
      ['agentId', 'authorId', 'factsVersion', 'files', 'manifest', 'op', 'packages'].sort()
    );
  });
});
