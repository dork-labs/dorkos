/**
 * An in-session tasks call that carries no session id still has its turn's
 * marks read, and they follow what it makes (Security on C9b-6). Before, the
 * registry handed such a call no provenance, so its marks read as none.
 *
 * @vitest-environment node
 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeshCore } from '@dorkos/mesh';
import { createTestDb } from '@dorkos/test-utils/db';
import { TaskStore } from '../../task-store.js';
import { gatedTaskTools, callTaskTool } from './gated-task-tools.js';
import { createTaskToolReach } from '../../../../startup/agent-tool-reach/task-tool-reach.js';
import { registerClaudeCodeFacts } from '../../../../startup/register-claude-code-facts.js';
import type { AgentIdentity } from '../../../core/agent-identity/agent-identity-service.js';
import type { AgentToolDeps } from '../../../core/agent-tool-kit/agent-tool-kit.js';
import type { TurnMarks } from '../../../core/turn-power/turn-marks.js';

// What the server's startup registers (DOR-4928).
registerClaudeCodeFacts();

let store: TaskStore;
let scratch: string;
let home: string;

beforeEach(async () => {
  store = new TaskStore(createTestDb());
  scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'task-sessionless-')));
  home = path.join(scratch, 'a');
  await fs.mkdir(home, { recursive: true });
});

afterEach(async () => {
  store.close();
  await fs.rm(scratch, { recursive: true, force: true });
});

/** Tool deps whose turn records answer marks through `marksOf`, with one agent at `home`. */
function depsWith(marksOf: (sessionId?: string, agentPath?: string) => TurnMarks): AgentToolDeps {
  const agents = [{ id: 'agent-a', projectPath: home }];
  return {
    taskStore: store,
    tasksReach: { ...createTaskToolReach(), marksOf },
    defaultCwd: scratch,
    dorkHome: scratch,
    meshCore: {
      listWithPaths: () => agents,
      getProjectPath: (id: string) => agents.find((a) => a.id === id)?.projectPath,
    } as unknown as MeshCore,
  } as unknown as AgentToolDeps;
}

const ARGS = { name: 'sweep', prompt: 'Sweep.', cron: '0 3 * * *', reason: 'It needs it.' };

describe('an in-session tasks call with no session id', () => {
  it("reads a verified agent's marks by its agent, and they follow the schedule it makes", async () => {
    const marksOf = vi.fn((sessionId?: string, agentPath?: string): TurnMarks =>
      sessionId === undefined && agentPath === home ? { outsider: true } : {}
    );
    const identity: AgentIdentity = {
      agentPath: home,
      displayName: 'A',
      createdAt: '2026-11-01T00:00:00.000Z',
    };
    const tools = gatedTaskTools(depsWith(marksOf), { identity, mcpServer: 'in-session' });
    const { isError, payload } = await callTaskTool(tools.tasks_create!, {
      ...ARGS,
      target: 'agent-a',
    });
    expect(payload).not.toHaveProperty('error');
    expect(isError).toBe(false);
    expect(marksOf).toHaveBeenCalledWith(undefined, home);
    const [made] = store.getTasks();
    expect(made?.originMarks).toMatchObject({ outsider: true });
    expect(made?.status).toBe('pending_approval');
  });

  it('with no verified agent either, is an outsider, and what it makes carries that', async () => {
    const tools = gatedTaskTools(depsWith(vi.fn((): TurnMarks => ({}))), {
      mcpServer: 'in-session',
    });
    const { isError } = await callTaskTool(tools.tasks_create!, ARGS);
    expect(isError).toBe(false);
    const [made] = store.getTasks();
    expect(made?.originMarks).toMatchObject({ outsider: true });
    expect(made?.status).toBe('pending_approval');
  });
});
