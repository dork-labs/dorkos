/**
 * `tasks_create` and `tasks_update` on a Trusted install (ADR 261006-225605,
 * spec `trusted-by-default-flip` §5.4).
 *
 * In a session the caller is one of our agents, so its schedule is armed at
 * once and recorded as `schedule.armed_by_agent`. Later prompt/runtime changes
 * wait for a person (DOR-3651). On the sessionless external `/mcp` server the caller cannot be told
 * from an outsider, so its schedule parks. The Careful half is
 * `task-tools.test.ts`, which runs on a Careful preset.
 *
 * @module services/tasks/agent-tools/__tests__/task-tools-trusted
 */
import { createTaskToolReach } from '../../../../startup/agent-tool-reach/task-tool-reach.js';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MeshCore } from '@dorkos/mesh';
import { createTestDb } from '@dorkos/test-utils/db';
import { TaskStore } from '../../task-store.js';
import type { AgentToolDeps } from '../../../core/agent-tool-kit/agent-tool-kit.js';
import { armedScheduleNote } from '../task-tool-copy.js';
import { getTasksTools } from '../task-tool-definitions.js';
import { composeDorkOsToolServer } from '../../../../startup/agent-tool-reach/in-session-tools.js';
import {
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../../core/agent-identity/agent-identity-service.js';
import {
  clearTestHomes,
  registerEveryFolderAsHome,
} from '../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { registerClaudeCodeFacts } from '../../../../startup/register-claude-code-facts.js';
import { useRealComputerReads } from '../../../runs/__tests__/computer-reads.fixture.js';

useRealComputerReads();

// What the server's startup registers (DOR-4928): unregistered, the protected-path policy
// refuses every path and turn code knows no Claude transcript.
registerClaudeCodeFacts();

vi.mock('../../../core/config-manager.js', () => ({
  configManager: {
    get: (key: string) =>
      key === 'permissions'
        ? { preset: 'trusted' }
        : // The person's saved zone, which no test machine is in (DOR-4120).
          key === 'profile'
          ? { timezone: 'Pacific/Auckland' }
          : undefined,
  },
}));

beforeEach(() => registerEveryFolderAsHome());
afterEach(() => clearTestHomes());

/** The shape `tool()` returns, narrowed to what this test drives. */
interface SessionTool {
  name: string;
  handler: (
    args: Record<string, unknown>,
    extra: unknown
  ) => Promise<{ content: { type: string; text: string }[]; isError?: boolean }>;
}

const GOOD_ARGS = {
  name: 'nightly-sweep',
  prompt: 'sweep the backlog',
  cron: '0 3 * * *',
  // Filed under the agent itself: only that arms unasked (DOR-3640 R1).
  target: 'agent-nb',
  reason: 'The overnight backlog needs sweeping before you start.',
};

describe('tasks_* on a Trusted install', () => {
  let store: TaskStore;
  let deps: AgentToolDeps;
  let emit: ReturnType<typeof vi.fn>;
  let dorkHome: string;
  let agentHome: string;

  beforeEach(async () => {
    store = new TaskStore(createTestDb());
    emit = vi.fn();
    dorkHome = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'dorkos-task-tools-trusted-'))
    );
    agentHome = path.join(dorkHome, 'agents', 'nb');
    await fs.mkdir(agentHome, { recursive: true });
    const agents = [{ id: 'agent-nb', name: 'nb', projectPath: agentHome }];
    deps = {
      taskStore: store,
      tasksReach: createTaskToolReach(),
      defaultCwd: '/tmp/test',
      dorkHome,
      activityService: { emit },
      meshCore: {
        listWithPaths: () => agents,
        getProjectPath: (id: string) => agents.find((a) => a.id === id)?.projectPath,
        // The in-session tool set reads the relay subject of the session's agent.
        getSubjectByPath: () => undefined,
      } as unknown as MeshCore,
    } as unknown as AgentToolDeps;
  });

  afterEach(async () => {
    store.close();
    await fs.rm(dorkHome, { recursive: true, force: true });
  });

  /** The tool set, with `resolveProvenance` as a session (present) or `/mcp` (absent) wires it. */
  function toolsWith(resolveProvenance?: () => { sessionId?: string; agentPath?: string }) {
    return Object.fromEntries(
      (getTasksTools(deps, resolveProvenance) as unknown as SessionTool[]).map((t) => [t.name, t])
    );
  }

  /** Call a tool and parse its single JSON content block. */
  async function call(tool: SessionTool, args: Record<string, unknown>) {
    const result = await tool.handler(args, undefined);
    return {
      isError: result.isError === true,
      payload: JSON.parse(result.content[0]!.text) as Record<string, unknown>,
    };
  }

  const inSession = () => toolsWith(() => ({ sessionId: 'ses-1', agentPath: agentHome }));

  it('arms an agent’s schedule in a session, says so, and records it', async () => {
    const { isError, payload } = await call(inSession().tasks_create!, GOOD_ARGS);

    expect(isError).toBe(false);
    expect((payload.schedule as { status: string }).status).toBe('active');
    expect(payload.note).toContain('It runs as Accept edits');
    expect(payload.note).toContain('Tell the person.');
    expect(payload.note).not.toContain('will run on its own');
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorType: 'agent',
        actorId: agentHome,
        eventType: 'schedule.armed_by_agent',
        metadata: { status: 'active' },
      })
    );
  });

  it('arms through the REAL composition root, which passes the session in', async () => {
    // The in-session server names its caller from the agent's identity, as every capability
    // call does (C9a), so the agent has one.
    await initAgentIdentityService(createTestDb()).mint({
      agentPath: agentHome,
      displayName: 'nb',
    });
    const session = { eventQueue: [], cwd: agentHome, sdkSessionId: 'ses-canonical' };
    const server = composeDorkOsToolServer(deps, session);
    const registered = (
      server.instance as unknown as { _registeredTools: Record<string, SessionTool> }
    )._registeredTools;

    try {
      const { payload } = await call(registered.tasks_create!, GOOD_ARGS);
      expect((payload.schedule as { status: string }).status).toBe('active');
    } finally {
      resetAgentIdentityService();
    }
  });

  it('stores a schedule that names no zone in the person’s zone (DOR-4120)', async () => {
    const { payload } = await call(inSession().tasks_create!, GOOD_ARGS);

    const schedule = payload.schedule as { timezone: string; filePath: string };
    expect(schedule.timezone).toBe('Pacific/Auckland');
    expect(store.getTask((payload.schedule as { id: string }).id)?.timezone).toBe(
      'Pacific/Auckland'
    );
    await expect(fs.readFile(schedule.filePath, 'utf8')).resolves.toContain(
      'timezone: Pacific/Auckland'
    );
  });

  it('gives an on-demand task no zone line (DOR-4120)', async () => {
    const { cron: _cron, ...onDemand } = GOOD_ARGS;
    const { isError, payload } = await call(inSession().tasks_create!, onDemand);

    expect(isError).toBe(false);
    const schedule = payload.schedule as { filePath: string };
    await expect(fs.readFile(schedule.filePath, 'utf8')).resolves.not.toContain('timezone:');
  });

  it('parks a schedule made over the external /mcp server', async () => {
    const { payload } = await call(toolsWith().tasks_create!, GOOD_ARGS);

    expect((payload.schedule as { status: string }).status).toBe('pending_approval');
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ eventType: 'tasks.task_created' }));
  });

  it.each([{ prompt: 'sweep the backlog and the inbox' }, { runtime: 'codex' }])(
    're-parks an agent’s own schedule after substitution %j',
    async (patch) => {
      const tools = inSession();
      const created = await call(tools.tasks_create!, GOOD_ARGS);
      const id = (created.payload.schedule as { id: string }).id;

      const { isError, payload } = await call(tools.tasks_update!, {
        id,
        ...patch,
      });

      expect(isError).toBe(false);
      expect(payload.needsReapproval).toBe(true);
      expect(store.getTask(id)!.status).toBe('pending_approval');
    }
  );

  it('withholds folder-rule previews from both MCP task lists and write replies', async () => {
    const tools = inSession();
    const created = await call(tools.tasks_create!, GOOD_ARGS);
    const id = (created.payload.schedule as { id: string }).id;
    const lists = [tools, toolsWith()];
    for (const toolset of lists) {
      const { payload } = await call(toolset.tasks_list!, {});
      for (const schedule of payload.schedules as Record<string, unknown>[]) {
        expect(schedule).not.toHaveProperty('folderRules');
      }
    }
    const changed = await call(tools.tasks_update!, { id, prompt: 'New instructions.' });
    expect(changed.payload.schedule).not.toHaveProperty('folderRules');
  });

  it('includes lastRunAt for a task whose latest run needs attention', async () => {
    const tools = inSession();
    const created = await call(tools.tasks_create!, GOOD_ARGS);
    const id = (created.payload.schedule as { id: string }).id;
    const run = store.createRun(id, 'scheduled');
    store.updateRun(run.id, { status: 'needs_attention', outcome: 'partial' });

    const { payload } = await call(tools.tasks_list!, {});

    const listed = (payload.schedules as Array<{ id: string; lastRunAt: string }>).find(
      (schedule) => schedule.id === id
    );
    expect(listed?.lastRunAt).toBe(run.startedAt);
  });

  it.each([{ permissionMode: 'dontAsk' }, { target: 'someone-else' }])(
    'refuses an agent’s restricted write %j without changing approval',
    async (patch) => {
      const tools = inSession();
      const created = await call(tools.tasks_create!, GOOD_ARGS);
      const id = (created.payload.schedule as { id: string }).id;
      const before = store.getTask(id);
      const response = await call(tools.tasks_update!, { id, ...patch });
      expect(response.isError).toBe(true);
      expect(store.getTask(id)).toEqual(before);
    }
  );

  it('re-asks when the same edit comes over the external /mcp server as the agent', async () => {
    const created = await call(inSession().tasks_create!, GOOD_ARGS);
    const id = (created.payload.schedule as { id: string }).id;

    const external = Object.fromEntries(
      (
        getTasksTools(
          deps,
          undefined,
          () => ({}),
          () => agentHome
        ) as unknown as SessionTool[]
      ).map((t) => [t.name, t])
    );
    const { payload } = await call(external.tasks_update!, {
      id,
      prompt: 'sweep the backlog and the inbox',
    });

    expect(payload.needsReapproval).toBe(true);
    expect(store.getTask(id)!.status).toBe('pending_approval');
  });

  it('refuses the same edit from a caller DorkOS cannot name (DOR-3640 R1)', async () => {
    const created = await call(inSession().tasks_create!, GOOD_ARGS);
    const id = (created.payload.schedule as { id: string }).id;

    const { isError, payload } = await call(toolsWith().tasks_update!, {
      id,
      prompt: 'sweep the backlog and the inbox',
    });

    expect(isError).toBe(true);
    expect(payload.code).toBe('not_your_schedule');
    expect(store.getTask(id)!.status).toBe('active');
  });
});

it('keeps an armed schedule armed in the reply when its execution description is missing', () => {
  const note = armedScheduleNote(undefined);
  expect(note).toBe(
    'Scheduled. The saved mode wasn’t reported. Tell the person to check the schedule.'
  );
  expect(note).not.toMatch(/until.*approv|will run on its own/i);
});
