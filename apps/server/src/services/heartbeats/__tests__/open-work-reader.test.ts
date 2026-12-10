/**
 * Which lanes are an agent's open work (DOR-3674): chats a `session_start` from one of its own
 * chats opened, over the last three days, read from `session_started_by` on a real database.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestDb } from '@dorkos/test-utils/db';
import { sessionMetadata, sessionNativeBindings, sessionStartedBy, type Db } from '@dorkos/db';
import { ulid } from 'ulidx';
import { createOpenWorkReader, LANE_OPEN_MS } from '../gatherers/open-work-reader.js';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../../runs/index.js';
import { createRunFactsSink } from '../../runs/run-facts-sink.js';
import {
  folderAgentField,
  holdRun,
  releaseRun,
  setRunAgentResolver,
} from '../../session/turn-port/facts.js';
import { setSessionAgentSources } from '../../core/agent-identity/session-agent.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../core/agent-identity/__tests__/agent-home-fixture.js';

const NOW = Date.parse('2026-11-02T12:00:00Z');
/** A space face with no runs, for the lane cases. */
const quietRuns = { liveRuns: () => [], list: () => [], watch: () => () => undefined };
const JUNO = { id: 'agent-juno', name: 'Juno', projectPath: '/agents/juno', cwd: null };

/** One `session_started_by` row. */
function started(db: Db, sessionId: string, parent: string | null, ageMs: number, kind = 'chat') {
  db.insert(sessionStartedBy)
    .values({
      sessionId,
      kind: kind as 'chat' | 'extension',
      startedBySessionId: parent,
      reason: `lane ${sessionId}`,
      createdAt: new Date(NOW - ageMs).toISOString(),
    })
    .run();
}

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  setSessionAgentSources(undefined);
  clearTestHomes();
});

describe('the lanes an agent started', () => {
  it('are the recent chats its own chats started, and no one else’s', async () => {
    const db = createTestDb();
    const owners: Record<string, string> = {
      'juno-chat': '/agents/juno',
      'otto-chat': '/agents/otto',
    };
    started(db, 'mine', 'juno-chat', 60 * 60 * 1000);
    started(db, 'theirs', 'otto-chat', 60 * 60 * 1000);
    started(db, 'too-old', 'juno-chat', LANE_OPEN_MS + 60 * 1000);
    started(db, 'no-parent', null, 60 * 60 * 1000);
    started(db, 'an-extension', 'juno-chat', 60 * 60 * 1000, 'extension');
    const asked: string[] = [];
    const built = createOpenWorkReader(db, {
      runs: quietRuns,
      agentPathOf: async (id) => {
        asked.push(id);
        return owners[id] ?? null;
      },
      now: () => NOW,
    });
    stop = built.stop;

    const lanes = await built.reader.lanesOf(JUNO, new Date(NOW));
    expect(lanes).toEqual([
      {
        sessionId: 'mine',
        startedAt: new Date(NOW - 3_600_000).toISOString(),
      },
    ]);
    // The heartbeat scan reads lanes every few minutes: a known starting chat is not asked again.
    await built.reader.lanesOf(JUNO, new Date(NOW));
    expect(asked.sort()).toEqual(['juno-chat', 'otto-chat']);
  });

  it('counts a lane started from a chat launched with only the agent’s folder (DOR-5038)', async () => {
    const db = createTestDb();
    registerTestHomes(['/agents/juno']);
    setSessionAgentSources({ db, liveCwd: () => undefined });
    const at = new Date(NOW).toISOString();
    db.insert(sessionMetadata)
      .values({ sessionId: 'juno-chat', runtime: 'claude-code', agentPath: null, createdAt: at })
      .run();
    db.insert(sessionNativeBindings)
      .values({
        sessionId: 'juno-chat',
        runtime: 'claude-code',
        cwd: '/agents/juno',
        createdAt: at,
      })
      .run();
    started(db, 'mine', 'juno-chat', 60 * 60 * 1000);
    const built = createOpenWorkReader(db, { runs: quietRuns, now: () => NOW });
    stop = built.stop;
    expect((await built.reader.lanesOf(JUNO, new Date(NOW))).map((l) => l.sessionId)).toEqual([
      'mine',
    ]);
  });

  it('reads a starting chat whose agent cannot be read as nobody’s', async () => {
    const db = createTestDb();
    started(db, 'mine', 'juno-chat', 60 * 60 * 1000);
    const built = createOpenWorkReader(db, {
      runs: quietRuns,
      agentPathOf: async () => {
        throw new Error('unreadable');
      },
      now: () => NOW,
    });
    stop = built.stop;
    expect(await built.reader.lanesOf(JUNO, new Date(NOW))).toEqual([]);
  });
});

describe('chat activity, read from the run record', () => {
  const ANA = '01KPRTANAAGENT000000000000';
  let clock = NOW;
  const held: string[] = [];
  afterEach(() => {
    for (const runId of held.splice(0)) releaseRun(runId);
    setRunAgentResolver(undefined);
    uninstallRunRecord();
  });

  it('counts a run in the agent’s folder as its activity, running then last active', async () => {
    installRunRecord(createTestDb(), { epoch: '01BOOTEPOCHOPENWORK0000000' });
    const record = getRunRecord()!;
    const report = createRunFactsSink(record.store).report;
    setRunAgentResolver((cwd) => (cwd.startsWith('/agents/ana') ? ANA : undefined));
    const built = createOpenWorkReader(createTestDb(), { runs: record.port, now: () => clock });
    stop = built.stop;
    expect(built.reader.agentActivity(ANA, new Set())).toBeUndefined();
    // A turn the agent opened in a worktree of its home, with no agent named.
    const runId = ulid();
    holdRun(runId);
    held.push(runId);
    report({
      kind: 'started',
      runId,
      sessionId: 'ana-lane',
      openedBy: 'runtime',
      runtime: 'claude-code',
      runtimeTurnRef: 1,
      ...folderAgentField('/agents/ana/.worktrees/fix'),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(built.reader.isRunning('ana-lane')).toBe(true);
    expect(built.reader.agentActivity(ANA, new Set())).toBe('running');
    expect(built.reader.agentActivity(ANA, new Set(['ana-lane']))).toBeUndefined();
    expect(built.computerActivity()).toBe('running');
    clock = NOW + 60_000;
    report({ kind: 'ended', runId, ending: 'completed' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(built.reader.isRunning('ana-lane')).toBe(false);
    expect(built.reader.agentActivity(ANA, new Set())).toBe(NOW + 60_000);
    expect(built.reader.agentActivity('01KPRTB0AGENT0000000000000', new Set())).toBeUndefined();
  });
});

// Security on DOR-3674: open-work reads `session_started_by`, the to-dos store and chat
// status, and starts or messages nothing; the beat decides. Pinned by what the two files import,
// so a later edit that reaches for a launcher or a sender fails here.
describe('open work only reads', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const SOURCES = ['../gatherers/open-work.ts', '../gatherers/open-work-reader.ts'];
  const SENDS =
    /launch|dispatch|chat-message|relay|beat-launch|post-to-room|room-service|notify|outbox|\.insert\(|\.update\(|\.delete\(/;

  it.each(SOURCES)('%s imports and calls nothing that starts, sends or writes', (file) => {
    const source = readFileSync(path.join(here, file), 'utf8');
    const imports = [...source.matchAll(/from '([^']+)'/g)].map((match) => match[1]!);
    expect(imports.filter((spec) => SENDS.test(spec))).toEqual([]);
    expect(source).not.toMatch(/\bdb\s*\.\s*(insert|update|delete)\b/);
  });
});
