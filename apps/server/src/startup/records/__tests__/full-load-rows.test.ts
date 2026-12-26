/**
 * What a launch at Full autonomy loaded that nobody approved is one Activity row, of the agent's
 * own folder settings and of a repository's alike, whatever run the chat has. The real launch
 * checks write through the port boot fills, to this Mac's Activity log. A row that was not saved is
 * written at the next launch, and never costs this one.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityItem } from '@dorkos/shared/activity-schemas';
import { createTestDb } from '@dorkos/test-utils/db';
import { logger } from '../../../lib/logger.js';
import { wireTestAsks } from '../../../services/core/approvals/computer-asks/__tests__/wire-test-asks.js';
import { initConfigManager } from '../../../services/core/config-manager.js';
import { saveFullAction } from '../../../services/core/turn-power/full-autonomy.js';
import { ActivityService } from '../../../services/record/activity/activity-service.js';
import { createRunFactsSink } from '../../../services/runs/run-facts-sink.js';
import { RunStore } from '../../../services/runs/run-store.js';
import { setFullLoadWriter } from '../../../services/runtimes/claude-code/folder-settings/full-load-line.js';
import { resolveFolderConfigForLaunch } from '../../../services/runtimes/claude-code/folder-settings/launch-folder-config.js';
import {
  isolateGitEnv,
  makeRepo,
  writeFile,
} from '../../../services/runtimes/claude-code/repo-settings/__tests__/git-fixture.js';
import { resolveRepoConfigForLaunch } from '../../../services/runtimes/claude-code/repo-settings/launch-repo-config.js';
import { forgetLiveRuns, holdLiveRun } from '../../../services/session/turn-port/live-runs.js';

const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const RUN = '01HZY8X3K7Q4M2N6P9R5T1V0WA';
const CHAT = 'chat-demo';
const HOOKS = {
  hooks: { PreToolUse: [{ matcher: '', hooks: [{ type: 'command', command: 'echo made-up' }] }] },
};

let dir: string;
let restoreEnv: () => void;
let cleanUp: () => void;
let worktree: string;
let store: RunStore;
let activity: ActivityService;
let rows: ActivityItem[];

/** Each launch check at Full, and the one line it writes. */
const LOADS = {
  'folder-config.load': {
    launch: () =>
      resolveFolderConfigForLaunch({
        agent: { id: AGENT, name: 'Demo' },
        home: dir,
        cwd: dir,
        full: true,
      }),
    label: 'loaded its hooks and settings',
  },
  'repo-config.load': {
    launch: () =>
      resolveRepoConfigForLaunch({
        agentName: 'Demo',
        home: dir,
        cwd: worktree,
        dorkHome: path.join(dir, 'dork-home'),
        full: true,
      }),
    label: 'loaded its settings.local.json',
  },
} as const;
const NAMES = Object.keys(LOADS) as (keyof typeof LOADS)[];

beforeEach(() => {
  restoreEnv = isolateGitEnv();
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'full-load-rows-')));
  initConfigManager(path.join(dir, 'dork-home'));
  writeFile(path.join(dir, '.claude/settings.json'), HOOKS);
  const repo = makeRepo({ 'README.md': 'made up' });
  cleanUp = repo.cleanup;
  worktree = repo.addWorktree('wt');
  writeFile(path.join(worktree, '.claude/settings.local.json'), HOOKS);
  wireTestAsks();
  const db = createTestDb();
  store = new RunStore(db, { epoch: '01BOOTEPOCH000000000000000' });
  rows = [];
  activity = new ActivityService(db);
  activity.observe((row) => rows.push(row));
  setFullLoadWriter((line) => saveFullAction(activity, line));
});

afterEach(() => {
  vi.restoreAllMocks();
  setFullLoadWriter(undefined);
  wireTestAsks(null);
  forgetLiveRuns();
  cleanUp();
  fs.rmSync(dir, { recursive: true, force: true });
  restoreEnv();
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

/** Let a line that is not waited for be saved. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe.each(NAMES)('%s at Full', (name) => {
  const { launch, label } = LOADS[name];

  it.each([
    ['in a dispatched turn', () => start('caller', { agentId: AGENT })],
    ['in a turn the agent started itself', () => start('runtime', { folderAgentId: AGENT })],
    ['in a run that names no agent', () => start('caller', {})],
    ['with no live run', () => {}],
  ])('%s is one row, by the agent at its home', async (_when, begin) => {
    begin();
    await launch();
    await settle();
    await launch();
    await settle();
    expect(rows).toEqual([
      expect.objectContaining({
        eventType: 'agent.full_action',
        actorType: 'agent',
        actorId: dir,
        actorLabel: 'Demo',
        resourceId: name,
        resourceLabel: expect.stringContaining(label),
      }),
    ]);
  });

  it.each([
    ['is refused', () => setFullLoadWriter(async () => false)],
    ['throws', () => setFullLoadWriter(() => Promise.reject(new Error('disk full')))],
    ['has no writer yet', () => setFullLoadWriter(undefined)],
  ])('a write that %s is said, and the next launch writes the row', async (_how, breakIt) => {
    const said = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    breakIt();
    await launch();
    await settle();
    expect(rows).toEqual([]);
    expect(said).toHaveBeenCalledWith(expect.stringContaining('[FullLoad]'), { action: name });
    setFullLoadWriter((line) => saveFullAction(activity, line));
    await launch();
    await settle();
    expect(rows).toHaveLength(1);
  });
});

describe('a repository loaded at Full by nobody DorkOS can name', () => {
  it('is one row by an agent, never a person', async () => {
    await resolveRepoConfigForLaunch({
      agentName: undefined,
      home: undefined,
      cwd: worktree,
      dorkHome: path.join(dir, 'dork-home'),
      full: true,
    });
    await settle();
    expect(rows).toEqual([expect.objectContaining({ actorType: 'agent', actorLabel: 'An agent' })]);
  });
});
