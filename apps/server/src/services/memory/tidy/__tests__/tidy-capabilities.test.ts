/**
 * A person's doors to an agent's memory tidy (DOR-4308), through the registry:
 * status, tidy now, and Undo, with a real tidy service and a fake model. The
 * doors are a person's only, so an agent caller is refused before any runs.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { noopLogger } from '@dorkos/shared/logger';
import {
  composeRegistry,
  personCaller,
  type CapabilityRegistry,
} from '../../../core/capabilities/index.js';
import { memoryDomain } from '../../memory-capabilities.js';
import { resetMemoryProvider } from '../../index.js';
import { memoryHistoryDir } from '../tidy-requests.js';
import { createMemoryTidyService, type TidyServiceAgent } from '../tidy-service.js';
import type { TidyModel } from '../tidy-run.js';

const MEMORY =
  '## Notes\n\n- builds take ten minutes on the main runner (noted in #ops, 2026-12-01)\n' +
  '- builds are about ten minutes (noted in #eng, 2026-12-02)\n' +
  '- the operator ships on Fridays (noted in a direct chat, 2026-12-03)\n';
const INBOX =
  '---\nname: inbox\ndescription: "waiting"\n---\n' +
  '- the staging box restarts at noon (noted in a direct chat, 2026-12-05)\n' +
  '- the lobby asked for a demo (noted in a direct chat, 2026-12-06)\n';
const MERGE = JSON.stringify({
  ops: [
    { op: 'merge', ids: ['m1', 'm2'], text: 'builds take about ten minutes on the main runner' },
    { op: 'keep', id: 'm3' },
  ],
});

let root: string;
let registry: CapabilityRegistry;
let agent: TidyServiceAgent;
let busy: boolean;
const memoryFile = () => path.join(agent.path, '.dork', 'MEMORY.md');

/** A person at the app with login off. */
const asPerson = () => ({
  person: personCaller({
    agentIdentityPresented: false,
    approvalTokenPresented: false,
    authorizationPresented: false,
    loginEnabled: () => false,
  })!,
});

const call = (id: string, input: Record<string, unknown>) =>
  registry.invoke(id, { agentId: agent.id, ...input }, asPerson()) as Promise<
    Record<string, unknown>
  >;

/** The first page of the agent's past tidies. */
const runs = async () =>
  (
    (await call('memory.tidy_runs', {})) as {
      runs: Array<Record<string, unknown> & { id: string }>;
    }
  ).runs;

beforeEach(async () => {
  resetMemoryProvider();
  root = await mkdtemp(path.join(os.tmpdir(), 'dorkos-tidy-doors-'));
  agent = { id: 'agent-wren', path: path.join(root, 'agents', 'wren'), runtime: 'claude-code' };
  await mkdir(path.join(agent.path, '.dork'), { recursive: true });
  await writeFile(memoryFile(), MEMORY, 'utf8');
  vi.stubEnv('DORK_HOME', path.join(root, 'dork-home'));
  busy = false;
  const model: TidyModel = async () => ({ text: MERGE });
  const service = createMemoryTidyService({
    agents: () => [agent],
    agentByPath: (p) => (p === agent.path ? agent : undefined),
    isBusy: () => busy,
    accountBusy: () => false,
    model,
    defaultMode: 'on',
  });
  registry = composeRegistry([memoryDomain], {
    logger: noopLogger,
    memoryDeps: { roomLabelForSession: () => null },
    memoryTidyDeps: { service, agentById: (id) => (id === agent.id ? agent : undefined) },
  });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe('memory.tidy_status', () => {
  it('shows the mode, fullness, inbox notes and no runs yet', async () => {
    const inbox = path.join(agent.path, '.dork', 'memory', 'inbox.md');
    await mkdir(path.dirname(inbox), { recursive: true });
    await writeFile(inbox, INBOX, 'utf8');

    expect(await call('memory.tidy_status', {})).toEqual({
      mode: 'on',
      inherited: true,
      fullness: Math.floor((MEMORY.length / 8000) * 100),
      inboxNotes: 2,
      lastTidiedAt: null,
      queued: false,
      supported: true,
    });
    expect(await call('memory.tidy_runs', {})).toEqual({ runs: [], nextCursor: null });
  });

  it('says an agent that does not run on Claude Code cannot be tidied', async () => {
    agent.runtime = 'codex';
    expect(await call('memory.tidy_status', {})).toMatchObject({ supported: false });
  });

  it('refuses an agent id nobody has', async () => {
    await expect(
      registry.invoke('memory.tidy_status', { agentId: 'agent-nobody' }, asPerson())
    ).rejects.toMatchObject({ payload: { code: 'AGENT_NOT_FOUND' } });
  });
});

describe('memory.tidy_runs', () => {
  /** Five past runs, written oldest first as the run list keeps them. */
  async function writeRuns() {
    const lines = [1, 2, 3, 4, 5].map((n) =>
      JSON.stringify({
        id: `run-${n}`,
        at: `2026-12-0${n}T12:00:00.000Z`,
        trigger: 'nightly',
        outcome: n === 5 ? 'proposed' : 'tidied',
        summary: `run ${n}`,
        undoable: true,
        snapshotId: `snap-${n}`,
      })
    );
    await mkdir(memoryHistoryDir(agent.path), { recursive: true });
    await writeFile(path.join(memoryHistoryDir(agent.path), 'runs.jsonl'), `${lines.join('\n')}\n`);
  }

  it('pages newest first, and only the newest tidied run is undoable', async () => {
    await writeRuns();
    const first = (await call('memory.tidy_runs', { limit: 2 })) as {
      runs: Array<{ id: string; undoable: boolean }>;
      nextCursor: string | null;
    };
    expect(first.runs.map((r) => [r.id, r.undoable])).toEqual([
      ['run-5', false],
      ['run-4', true],
    ]);
    expect(first.runs[0]).not.toHaveProperty('snapshotId');

    const rest = (await call('memory.tidy_runs', { cursor: first.nextCursor, limit: 10 })) as {
      runs: Array<{ id: string; undoable: boolean }>;
      nextCursor: string | null;
    };
    expect(rest.runs.map((r) => [r.id, r.undoable])).toEqual([
      ['run-3', false],
      ['run-2', false],
      ['run-1', false],
    ]);
    expect(rest.nextCursor).toBeNull();
  });

  it('refuses a cursor it did not give, never reading it as page one', async () => {
    await writeRuns();
    await expect(call('memory.tidy_runs', { cursor: 'not-a-cursor' })).rejects.toMatchObject({
      payload: { code: 'INVALID_CURSOR' },
    });
  });
});

describe('memory.tidy_now', () => {
  it('queues a tidy that waits while the agent is busy', async () => {
    busy = true;
    expect(await call('memory.tidy_now', {})).toEqual({ queued: true });
    expect(await call('memory.tidy_status', {})).toMatchObject({ queued: true });
    expect(await runs()).toEqual([]);
  });

  it('runs it, and the status lists the run as undoable without its snapshot id', async () => {
    await call('memory.tidy_now', {});
    await vi.waitFor(async () => expect(await runs()).toHaveLength(1));
    const [run] = await runs();
    expect(run).toMatchObject({ outcome: 'tidied', undoable: true, trigger: 'manual' });
    expect(run).not.toHaveProperty('snapshotId');
  });
});

describe('memory.tidy_undo', () => {
  it('puts back the last tidy once, and refuses a second Undo', async () => {
    await call('memory.tidy_now', {});
    await vi.waitFor(async () => expect(await runs()).toHaveLength(1));
    expect(await readFile(memoryFile(), 'utf8')).not.toBe(MEMORY);
    const [run] = await runs();

    expect(await call('memory.tidy_undo', { runId: run!.id })).toEqual({ undone: true });
    expect(await readFile(memoryFile(), 'utf8')).toBe(MEMORY);
    expect(await runs()).toMatchObject([{ outcome: 'undone', undoable: false }]);
    await expect(call('memory.tidy_undo', { runId: run!.id })).rejects.toMatchObject({
      payload: { code: 'TIDY_NOT_UNDOABLE' },
    });
  });

  it('lets only one of two Undos at once put the memory back', async () => {
    await call('memory.tidy_now', {});
    await vi.waitFor(async () => expect(await runs()).toHaveLength(1));
    const [run] = await runs();

    const results = await Promise.allSettled([
      call('memory.tidy_undo', { runId: run!.id }),
      call('memory.tidy_undo', { runId: run!.id }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { payload: { code: 'TIDY_NOT_UNDOABLE' } },
    });
    expect(await readFile(memoryFile(), 'utf8')).toBe(MEMORY);
  });

  it('refuses a run id that is not the newest tidy', async () => {
    await expect(call('memory.tidy_undo', { runId: 'made-up-run' })).rejects.toMatchObject({
      payload: { code: 'TIDY_NOT_UNDOABLE' },
    });
  });
});

describe('the doors are a person’s only', () => {
  it.each([
    ['memory.tidy_status', {}],
    ['memory.tidy_runs', {}],
    ['memory.tidy_now', {}],
    ['memory.tidy_undo', { runId: 'any-run' }],
    ['memory.tidy_mode', { mode: 'off' }],
  ])('%s refuses an agent caller, PERSON_ONLY, and changes nothing', async (id, input) => {
    const identity = {
      agentPath: agent.path,
      displayName: 'Wren',
      createdAt: '2026-12-01T12:00:00.000Z',
    };
    await expect(
      registry.invoke(id, { agentId: agent.id, ...input }, { identity })
    ).rejects.toMatchObject({ payload: { code: 'PERSON_ONLY' } });
    expect(await readFile(memoryFile(), 'utf8')).toBe(MEMORY);
  });

  it('none of them is an agent tool', () => {
    const ids = [
      'memory.tidy_status',
      'memory.tidy_runs',
      'memory.tidy_now',
      'memory.tidy_undo',
      'memory.tidy_mode',
    ];
    const doors = memoryDomain.capabilities.filter((c) => ids.includes(c.id));
    expect(doors).toHaveLength(5);
    for (const capability of doors) {
      expect(capability.surfaces.mcp).toBeUndefined();
    }
  });
});
