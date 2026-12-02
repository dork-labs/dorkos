/**
 * When DorkOS looks for an agent's runtime, model or effort changed outside
 * DorkOS (DOR-2337): every agent has a baseline before an edit could matter,
 * the record lives in DorkOS's own state, and a scheduled fire runs on exactly
 * what its check read.
 *
 * @module services/tasks/approvals/__tests__/agent-execution-watch
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestDb } from '@dorkos/test-utils/db';
import { writeManifest, readManifest } from '@dorkos/shared/manifest';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import type { Task } from '@dorkos/shared/types';

import { TaskStore } from '../../task-store.js';

/** The install's preset, read through the mocked config. Careful unless a case says otherwise. */
const posture = vi.hoisted(() => ({ preset: 'careful' as 'careful' | 'trusted' }));
vi.mock('../../../core/config-manager.js', () => ({
  configManager: {
    get: (key: string) => (key === 'permissions' ? { preset: posture.preset } : undefined),
  },
}));

import {
  agentExecutionRecordPath,
  startAgentExecutionWatch,
  type AgentExecutionWatch,
  type WatchedAgent,
} from '../agent-execution-watch.js';

describe('startAgentExecutionWatch', () => {
  let root: string;
  let dorkHome: string;
  let agents: WatchedAgent[];
  let store: TaskStore;
  let raised: string[];
  let watch: AgentExecutionWatch;

  async function addAgent(id: string, model = 'claude-sonnet-4'): Promise<string> {
    const projectPath = path.join(root, id);
    fs.mkdirSync(projectPath, { recursive: true });
    await writeManifest(projectPath, {
      id,
      name: id,
      description: '',
      runtime: 'claude-code',
      model,
      capabilities: [],
      behavior: { responseMode: 'always' },
      registeredAt: new Date().toISOString(),
      registeredBy: 'test',
      personaEnabled: true,
      isSystem: false,
      enabledToolGroups: {},
      mcpServers: [],
      workspace: { mode: 'home' },
    } as AgentManifest);
    agents.push({ id, name: id, projectPath });
    return projectPath;
  }

  async function editFile(projectPath: string, fields: Partial<AgentManifest>): Promise<void> {
    await writeManifest(projectPath, { ...(await readManifest(projectPath))!, ...fields });
  }

  function follower(agentId: string): Task {
    return store.createTask({
      name: `digest-${agentId}`,
      description: 'digest',
      prompt: 'Post the digest.',
      cron: '0 7 * * *',
      agentId,
      filePath: `/skills/digest-${agentId}/SKILL.md`,
    });
  }

  /** The agents the record holds a baseline for. */
  function baselines(): string[] {
    const file = agentExecutionRecordPath(dorkHome);
    return fs.existsSync(file) ? Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))) : [];
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'exec-watch-'));
    dorkHome = path.join(root, 'dork-home');
    agents = [];
    store = new TaskStore(createTestDb());
    raised = [];
    watch = startAgentExecutionWatch({
      dorkHome,
      store,
      agents: () => agents,
      onParked: async (tasks) => {
        raised.push(...tasks.map((t) => t.id));
      },
      activity: { emit: async () => {} },
      logger: { warn: () => {} },
    });
  });

  afterEach(() => {
    watch.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('gives every registered agent a baseline at boot, followed or not', async () => {
    // Purpose: an agent first seen after an edit would carry the edit in as its
    // baseline, silently. An agent nobody follows yet can gain a follower later.
    const lonely = await addAgent('01JQXYZAGENT10NE1Y00000000');
    await watch.checkAll();
    expect(baselines()).toEqual(['01JQXYZAGENT10NE1Y00000000']);

    const task = follower('01JQXYZAGENT10NE1Y00000000');
    await editFile(lonely, { model: 'claude-opus-4' });
    await watch.checkAll();

    expect(store.getTask(task.id)!.status).toBe('pending_approval');
    expect(raised).toEqual([task.id]);
  });

  it('forgets an agent that leaves, so a later agent under its id starts fresh', async () => {
    const leaving = await addAgent('01JQXYZAGENT1EAV1NG0000000');
    await watch.checkAgent(leaving);

    await watch.forget('01JQXYZAGENT1EAV1NG0000000');

    expect(baselines()).toEqual([]);
  });

  it('gives an agent a baseline when a schedule of its is approved', async () => {
    // Purpose: the last line of defence for an agent nothing else looked at.
    await addAgent('01JQXYZAGENTNEW00000000000');

    follower('01JQXYZAGENTNEW00000000000');

    await vi.waitFor(() => expect(baselines()).toEqual(['01JQXYZAGENTNEW00000000000']));
  });

  it('answers what the check before a fire read, for the run to use', async () => {
    const projectPath = await addAgent('01JQXYZAGENTF1RE0000000000');
    const task = follower('01JQXYZAGENTF1RE0000000000');
    await watch.checkAll();

    expect(await watch.beforeScheduledFire(task)).toEqual({
      runtime: 'claude-code',
      model: 'claude-sonnet-4',
    });

    await editFile(projectPath, { model: 'claude-opus-4' });
    expect(await watch.beforeScheduledFire(task)).toEqual({
      runtime: 'claude-code',
      model: 'claude-opus-4',
    });
    expect(store.getTask(task.id)!.status).toBe('pending_approval');
  });
});
