/**
 * `GET /api/agents/:agentId/heartbeat` (spec `heartbeats` §7.6, §13): what the
 * Heartbeat page reads, over a real heartbeat store, real measures and a real
 * HEARTBEAT.md on disk. Served by the capability mount (`heartbeat.view_page`,
 * DOR-4978): a person's page, which an agent and a program are refused.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The chain these routes run behind reads config and the tunnel per request.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn().mockReturnValue(null), set: vi.fn() },
}));
vi.mock('../../services/core/tunnel-manager.js', () => ({
  tunnelManager: { status: { enabled: false, connected: false, url: null } },
}));
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import { HeartbeatStatusSchema } from '@dorkos/shared/heartbeat-schemas';

const viewer = vi.hoisted(() => ({ owner: true }));
vi.mock('../../lib/caller-authority.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/caller-authority.js')>()),
  refuseUnlessAccountOwner: () => (viewer.owner ? undefined : 'not-the-owner'),
}));

import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import {
  heartbeatPageCapability,
  setHeartbeatPageReader,
} from '../../services/heartbeats/measures/page-capability.js';
import { HeartbeatStore } from '../../services/heartbeats/heartbeat-store.js';
import { heartbeatStatus } from '../../services/heartbeats/heartbeat-status.js';
import { RaiseStore } from '../../services/heartbeats/raises/raise-store.js';
import { measureAgent } from '../../services/heartbeats/measures/measures.js';
import type { Db } from '@dorkos/db';
import { useProgramKeys } from '../../http/__tests__/program-keys.js';

const target = swappableServer();
let root: string;
let store: HeartbeatStore;
let raises: RaiseStore;
let enabled: boolean;
let db: Db;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'heartbeat-route-'));
  await mkdir(join(root, '.dork'), { recursive: true });
  db = createTestDb();
  store = new HeartbeatStore(db);
  raises = new RaiseStore(db);
  enabled = true;
  viewer.owner = true;
  const agent = { id: 'agent-juno', name: 'Juno', runtime: 'doe', projectPath: root };
  setHeartbeatPageReader({
    status: (agentId, viewerIsOwner, days) =>
      heartbeatStatus({
        viewerIsOwner,
        agent: agentId === agent.id ? agent : undefined,
        store,
        runner: {
          nextBeatAt: () => new Date('2026-10-12T15:00:00Z'),
          nextReportAt: () => new Date('2026-10-13T13:00:00Z'),
        },
        raises,
        managerOf: () => 'acct-owner',
        enabled,
        runtimeRegistered: (runtime) => runtime === 'doe',
        isAgent: (id) => id.startsWith('agent-'),
        checks: async (a, viewer) => ({
          runsOn: 'runtime',
          runtime: a.runtime,
          today: 0,
          tokens: 0,
          offer: viewer,
        }),
        measures: (a) =>
          measureAgent(db, {
            agentId: a.id,
            agentPath: a.projectPath,
            isAgent: (id) => id.startsWith('agent-'),
            now: Date.parse('2026-10-12T16:00:00Z'),
            ...(days !== undefined ? { days } : {}),
          }),
      }),
  });
  target.mount(
    honoGroupListener(
      capabilityGroup({ name: 'heartbeat', capabilities: [heartbeatPageCapability] })
    )
  );
});

afterEach(async () => {
  setHeartbeatPageReader(undefined);
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

// The gate verifies a presented key in every posture (DOR-5313): these are live keys.
useProgramKeys([{ bearer: 'some-key', keyId: 'key-some-key', userId: 'user-program' }]);

describe('GET /api/agents/:agentId/heartbeat', () => {
  it('answers how the agent wakes, its next beat, its last beats and what is held for people', async () => {
    // The fixtures below are fixed instants, and what is held and reported
    // depends on the clock. Pinned to the afternoon they describe, or the test
    // starts failing the moment real time passes the held post's delivery time.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-12T16:00:00Z'));
    await writeFile(
      join(root, '.dork', 'HEARTBEAT.md'),
      '---\nwake: timed\n---\n- Watch invoices.'
    );
    store.insertBeat({
      id: 'b1',
      agentId: 'agent-juno',
      startedAt: '2026-10-12T14:00:00Z',
      kind: 'pulse',
      wake: 'timer',
    });
    store.finishBeat('b1', {
      outcome: 'worked',
      summary: 'Answered Dorian.',
      turnSessionId: 'beat-chat-1',
    });
    const held = {
      agentId: 'agent-juno',
      beatId: 'b1',
      rung: 'dm' as const,
      text: 'Acme paid.',
      key: 'k',
      about: null,
      urgent: 0,
      roomId: null,
      deliverAfter: '2026-10-13T13:00:00Z',
      state: 'held' as const,
      createdAt: '2026-10-12T14:00:00Z',
    };
    store.insertOutbox({ ...held, id: 'o1', toAccount: 'acct-owner' });
    store.insertOutbox({ ...held, id: 'o2', toAccount: 'agent-otto' });

    const res = await request(target.server).get('/api/agents/agent-juno/heartbeat');
    expect(res.status).toBe(200);
    const body = HeartbeatStatusSchema.parse(res.body);
    expect(body).toMatchObject({
      enabled: true,
      wake: 'timed',
      nextBeatAt: '2026-10-12T15:00:00.000Z',
      skippedReason: null,
    });
    expect(body.lastBeats).toMatchObject([
      { id: 'b1', outcome: 'worked', summary: 'Answered Dorian.', sessionId: 'beat-chat-1' },
    ]);
    expect(body.held).toMatchObject([{ id: 'o1', text: 'Acme paid.' }]);
    // The next report: who reads it, when, and the one beat turn it covers so far.
    raises.queueItem(
      'i1',
      { agentId: 'agent-juno', kind: 'raise', text: 'Invoice sent.' },
      '2026-10-12T14:01:00Z'
    );
    const withLine = HeartbeatStatusSchema.parse(
      (await request(target.server).get('/api/agents/agent-juno/heartbeat')).body
    );
    expect(body.report).toEqual({
      cadence: 'daily',
      to: 'acct-owner',
      nextReportAt: '2026-10-13T13:00:00.000Z',
      items: 1,
    });
    expect(withLine.report.items).toBe(2);

    // Anyone else sees that something is held, not what it says, nor the chat.
    viewer.owner = false;
    const member = HeartbeatStatusSchema.parse(
      (await request(target.server).get('/api/agents/agent-juno/heartbeat')).body
    );
    expect(member.held).toMatchObject([{ id: 'o1', text: null }]);
    expect(member.lastBeats[0]!.sessionId).toBeNull();
  });

  it('says why the settings at the top of HEARTBEAT.md do not read, and shows the last good ones', async () => {
    store.patchState('agent-juno', { lastValidFrontmatter: JSON.stringify({ wake: 'timed' }) });
    await writeFile(join(root, '.dork', 'HEARTBEAT.md'), '---\nwake: often\n---\n- Watch.');
    const res = await request(target.server).get('/api/agents/agent-juno/heartbeat');
    expect(res.body.fileError).toMatch(/^wake: /);
    expect(res.body.wake).toBe('timed');
  });

  it('says why it does not beat when heartbeats are off, and wakes on events with no file', async () => {
    enabled = false;
    const res = await request(target.server).get('/api/agents/agent-juno/heartbeat');
    expect(res.body).toMatchObject({
      enabled: false,
      wake: 'events',
      skippedReason: 'Heartbeats are off.',
    });
  });

  it('answers 404 for an agent that does not exist', async () => {
    const res = await request(target.server).get('/api/agents/nobody/heartbeat');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'not_found', detail: 'No agent with that id.' });
  });

  it('refuses an agent and a program, naming the tool an agent reads a heartbeat with', async () => {
    for (const header of [
      ['X-DorkOS-Agent', 'juno-token'],
      ['Authorization', 'Bearer some-key'],
    ] as const) {
      const res = await request(target.server)
        .get('/api/agents/agent-juno/heartbeat')
        .set(header[0], header[1]);
      expect(res.status, header[0]).toBe(403);
      expect(res.body).toMatchObject({ code: 'person_only' });
    }
    const agent = await request(target.server)
      .get('/api/agents/agent-juno/heartbeat')
      .set('X-DorkOS-Agent', 'juno-token');
    expect(agent.body.detail).toBe('Agents read a heartbeat with heartbeat_status.');
  });

  it('lists the last 50 beats and the measures over the default 7 days', async () => {
    for (let i = 0; i < 55; i += 1) {
      const startedAt = new Date(Date.parse('2026-10-12T14:00:00Z') - i * 60_000).toISOString();
      store.insertBeat({
        id: `b${i}`,
        agentId: 'agent-juno',
        startedAt,
        kind: 'pulse',
        wake: 'timer',
      });
      store.finishBeat(`b${i}`, { endedAt: startedAt, outcome: 'quiet', summary: 'Nothing new.' });
    }
    const res = await request(target.server).get('/api/agents/agent-juno/heartbeat');
    expect(res.status).toBe(200);
    const body = HeartbeatStatusSchema.parse(res.body);
    expect(body.lastBeats).toHaveLength(50);
    expect(body.measures.windowDays).toBe(7);
    expect(body.measures.supporting.beats).toBe(55);
    expect(body.measures.supporting.quietBeats).toMatchObject({ part: 55, whole: 55 });
  });

  it('widens the measures with ?days= and refuses a window it cannot read', async () => {
    store.insertBeat({
      id: 'old',
      agentId: 'agent-juno',
      startedAt: '2026-09-30T14:00:00Z',
      kind: 'pulse',
      wake: 'timer',
    });
    store.finishBeat('old', { endedAt: '2026-09-30T14:01:00Z', outcome: 'quiet' });
    const week = await request(target.server).get('/api/agents/agent-juno/heartbeat');
    expect(week.body.measures.supporting.beats).toBe(0);
    const month = await request(target.server).get('/api/agents/agent-juno/heartbeat?days=30');
    expect(month.body.measures).toMatchObject({ windowDays: 30, supporting: { beats: 1 } });
    for (const days of ['0', '91', 'soon']) {
      const res = await request(target.server).get(`/api/agents/agent-juno/heartbeat?days=${days}`);
      expect(res.status, days).toBe(400);
      expect(res.body.code).toBe('invalid_request');
    }
  });
});
