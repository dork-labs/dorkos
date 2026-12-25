/**
 * An agent's change to its own folder is one Activity row on every run, with
 * this Mac's run store, live-run read, record writers and Activity log.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityItem } from '@dorkos/shared/activity-schemas';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  setLiveRunRead,
  setRecordSinkSlot,
} from '../../../services/core/record-producer/record-producer.js';
import {
  recordFullAction,
  saveFullAction,
  setMarkedFullActivity,
} from '../../../services/core/turn-power/full-autonomy.js';
import { ActivityService } from '../../../services/record/activity/activity-service.js';
import { mintLocalRecordFrom } from '../../../services/runs/records/from.js';
import {
  createRecordWriters,
  resetRecordPorts,
  setRecordPorts,
} from '../../../services/runs/records/index.js';
import { createRunBackgroundWork } from '../../../services/runs/run-background-work.js';
import { createRunFactsSink } from '../../../services/runs/run-facts-sink.js';
import { RunStore } from '../../../services/runs/run-store.js';
import {
  noteOwnFolderChanges,
  setOwnFolderWriter,
} from '../../../services/runtimes/claude-code/folder-settings/own-folder-watch.js';
import { resetOwnFolderWatch } from '../../../services/runtimes/shared/policy/own-folder.js';
import { forgetLiveRuns, holdLiveRun } from '../../../services/session/turn-port/live-runs.js';
import { liveRunReadOf } from '../live-run-read.js';

const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const RUN = '01HZY8X3K7Q4M2N6P9R5T1V0WA';
const CHAT = 'chat-demo';
let home: string;
let store: RunStore;
let rows: ActivityItem[];

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'own-folder-rows-')));
  vi.stubEnv('DORK_HOME', path.join(home, 'data'));
  resetOwnFolderWatch();
  const db = createTestDb();
  store = new RunStore(db, { epoch: '01BOOTEPOCH000000000000000' });
  rows = [];
  const activity = new ActivityService(db);
  activity.observe((row) => rows.push(row));
  const writers = createRecordWriters({ work: createRunBackgroundWork(db, store), store });
  const from = mintLocalRecordFrom();
  setRecordSinkSlot({ record: (record) => void writers.write(record, from) });
  setLiveRunRead(liveRunReadOf(() => store));
  setRecordPorts({
    agentOf: (id) => (id === AGENT ? { name: 'Demo', path: home } : undefined),
    fullAction: recordFullAction,
  });
  setMarkedFullActivity(activity);
  setOwnFolderWriter((line) => saveFullAction(activity, line));
});

afterEach(() => {
  vi.unstubAllEnvs();
  setOwnFolderWriter(undefined);
  setMarkedFullActivity(undefined);
  setRecordSinkSlot(undefined);
  setLiveRunRead(undefined);
  resetRecordPorts();
  forgetLiveRuns();
  fs.rmSync(home, { recursive: true, force: true });
});

/** Start a turn in the chat, as a dispatched one, or as one the runtime opened itself. */
function start(openedBy: 'caller' | 'runtime', who: { agentId?: string; folderAgentId?: string }) {
  const runId =
    openedBy === 'caller'
      ? store.create({ chatKey: CHAT, status: 'queued', openedBy, origin: null }).id
      : RUN;
  createRunFactsSink(store).report({
    kind: 'started',
    runId,
    sessionId: CHAT,
    openedBy,
    runtime: 'claude-code',
    runtimeTurnRef: 1,
    ...who,
  });
  holdLiveRun(CHAT, runId);
}

describe('an own-folder change', () => {
  it.each([
    ['in a dispatched turn', () => start('caller', { agentId: AGENT })],
    ['in a turn the agent started itself', () => start('runtime', { folderAgentId: AGENT })],
    ['in a run that names no agent', () => start('caller', {})],
    ['with no live run', () => {}],
  ])('%s is one row, by the agent at its home', async (_when, begin) => {
    begin();
    const watch = { home, agentName: 'Demo', sessionId: CHAT };
    await noteOwnFolderChanges(watch, 'launch');
    rows = [];
    fs.writeFileSync(path.join(home, '.mcp.json'), '{}');
    await noteOwnFolderChanges(watch, 'turn-end');
    await noteOwnFolderChanges(watch, 'launch');
    expect(rows).toEqual([
      expect.objectContaining({
        eventType: 'agent.full_action',
        actorType: 'agent',
        actorId: home,
        actorLabel: 'Demo',
        resourceLabel: 'changed its own folder setup: .mcp.json',
      }),
    ]);
  });

  it('is DorkOS’s row in a live run too, when the last look was an earlier run’s', async () => {
    const watch = { home, agentName: 'Demo', sessionId: CHAT };
    await noteOwnFolderChanges(watch, 'launch');
    rows = [];
    fs.writeFileSync(path.join(home, '.mcp.json'), '{}');
    resetOwnFolderWatch();
    start('caller', { agentId: AGENT });
    await noteOwnFolderChanges(watch, 'launch');
    expect(rows).toEqual([
      expect.objectContaining({ actorType: 'system', actorId: null, actorLabel: 'DorkOS' }),
    ]);
  });
});
