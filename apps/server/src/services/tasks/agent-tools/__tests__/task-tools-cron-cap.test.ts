/**
 * The `tasks_create` and `tasks_update` tools hold a cron to 256 bytes, like the
 * HTTP routes: the registry refuses the arguments before anything runs, and a
 * handler reached without the registry refuses the cron on its own.
 *
 * @vitest-environment node
 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MeshCore } from '@dorkos/mesh';
import { createTestDb } from '@dorkos/test-utils/db';
import { TASK_CRON_TOO_LONG } from '@dorkos/shared/task-cron';
import { TaskStore } from '../../task-store.js';
import { gatedTaskTools, ungatedTaskTools, callTaskTool } from './gated-task-tools.js';
import { createTaskToolReach } from '../../../../startup/agent-tool-reach/task-tool-reach.js';
import { registerClaudeCodeFacts } from '../../../../startup/register-claude-code-facts.js';
import type { AgentIdentity } from '../../../core/agent-identity/agent-identity-service.js';
import type { AgentToolDeps } from '../../../core/agent-tool-kit/agent-tool-kit.js';

// What the server's startup registers (DOR-4928).
registerClaudeCodeFacts();

// Crons croner reads, 256 and 257 bytes long: the cap is the only thing between them.
const minutes = Array.from({ length: 60 }, (_, i) => i).join(',');
const hours = Array.from({ length: 24 }, (_, i) => i).join(',');
const AT_CAP = `${minutes} ${hours} 1,2,3,4,5,6,7,8,9,10 * *`;
const OVER_CAP = `${minutes} ${hours} 1,2,3,4,5,6,7,8,10,11 * *`;

let store: TaskStore;
let scratch: string;
let home: string;

beforeEach(async () => {
  store = new TaskStore(createTestDb());
  scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'task-cron-cap-')));
  home = path.join(scratch, 'a');
  await fs.mkdir(home, { recursive: true });
});

afterEach(async () => {
  store.close();
  await fs.rm(scratch, { recursive: true, force: true });
});

/** Tool deps with one agent at `home`. */
function deps(): AgentToolDeps {
  const agents = [{ id: 'agent-a', projectPath: home }];
  return {
    taskStore: store,
    tasksReach: { ...createTaskToolReach(), marksOf: () => ({}) },
    defaultCwd: scratch,
    dorkHome: scratch,
    meshCore: {
      listWithPaths: () => agents,
      getProjectPath: (id: string) => agents.find((a) => a.id === id)?.projectPath,
    } as unknown as MeshCore,
  } as unknown as AgentToolDeps;
}

/** The verified agent at `home`, calling over the in-session server. */
const asAgent = (): { identity: AgentIdentity } => ({
  identity: { agentPath: home, displayName: 'A', createdAt: '2026-11-01T00:00:00.000Z' },
});

const createArgs = (cron: string) => ({
  name: 'sweep',
  prompt: 'Sweep.',
  cron,
  reason: 'It needs it.',
  target: 'agent-a',
});

describe('the tasks tools cron cap', () => {
  it('tasks_create accepts a cron of exactly 256 bytes and refuses 257', async () => {
    const tools = gatedTaskTools(deps(), asAgent());

    // The registry parses the arguments before anything runs, and refuses them.
    await expect(callTaskTool(tools.tasks_create!, createArgs(OVER_CAP))).rejects.toThrow(
      TASK_CRON_TOO_LONG
    );
    expect(store.getTasks()).toHaveLength(0);

    const at = await callTaskTool(tools.tasks_create!, createArgs(AT_CAP));
    expect(at.payload).not.toHaveProperty('error');
    expect(store.getTasks()[0]?.cron).toBe(AT_CAP);
  });

  it('tasks_update accepts a cron of exactly 256 bytes and refuses 257', async () => {
    const tools = gatedTaskTools(deps(), asAgent());
    await callTaskTool(tools.tasks_create!, createArgs('0 3 * * *'));
    const id = store.getTasks()[0]!.id;

    await expect(callTaskTool(tools.tasks_update!, { id, cron: OVER_CAP })).rejects.toThrow(
      TASK_CRON_TOO_LONG
    );
    expect(store.getTask(id)?.cron).toBe('0 3 * * *');

    const at = await callTaskTool(tools.tasks_update!, { id, cron: AT_CAP });
    expect(at.payload).not.toHaveProperty('error');
    expect(store.getTask(id)?.cron).toBe(AT_CAP);
  });

  it('a handler reached without the registry refuses 257 bytes on its own', async () => {
    const tools = ungatedTaskTools(deps(), { cwd: home, agentPath: home });

    const over = await callTaskTool(tools.tasks_create!, createArgs(OVER_CAP));
    expect(over.isError).toBe(true);
    expect(JSON.stringify(over.payload)).toContain(TASK_CRON_TOO_LONG);
    expect(store.getTasks()).toHaveLength(0);
  });
});
