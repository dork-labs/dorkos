/**
 * Turn marks that outlive the process (DOR-3036): a room post's marks on its row, an external
 * caller's marks on the schedules it writes, and a queued extension message's mark after restart.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestDb } from '@dorkos/test-utils/db';
import { READ_ONLY_LEVEL } from '@dorkos/shared/permission-semantics';
import type { RoomWithRoster } from '@dorkos/shared/room-schemas';
import { entryMarksOf, noteEntryLevel, setEntryMarksStore } from '../turn-levels.js';
import { createEntryMarksStore } from '../../../rooms/limits/entry-marks-store.js';
import { ceilingForEntry } from '../../../rooms/limits/turn-ceiling.js';
import { teammateOf } from '../../../rooms/limits/space-teammates.js';
import {
  agentLookupFor,
  createRoomHarness,
  type RoomHarness,
  viewerOf,
} from '../../../rooms/__tests__/room-test-harness.js';
import { getTasksTools } from '../../../tasks/agent-tools/task-tool-definitions.js';
import {
  externalCallerAgent,
  externalCallerMarks,
} from '../../../tasks/agent-tools/task-agent-capabilities.js';
import { createTaskToolReach } from '../../../../startup/agent-tool-reach/task-tool-reach.js';
import { TaskStore } from '../../../tasks/task-store.js';
import type { AgentToolDeps } from '../../agent-tool-kit/agent-tool-kit.js';
import { registerClaudeCodeFacts } from '../../../../startup/register-claude-code-facts.js';
import { useRealComputerReads } from '../../../runs/__tests__/computer-reads.fixture.js';

useRealComputerReads();

// What the server's startup registers (DOR-4928): unregistered, the protected-path policy
// refuses every path and turn code knows no Claude transcript.
registerClaudeCodeFacts();

const PRIYA = { roomId: 'space-room', authorId: 'priya' };

describe('a room post’s marks, after a restart', () => {
  let harness: RoomHarness;
  let channel: RoomWithRoster;
  let bo: string;

  beforeEach(() => {
    harness = createRoomHarness({
      agents: agentLookupFor({
        '/agents/bo': { name: 'bo', displayName: 'Bo', responseMode: 'mention-only' },
      }),
    });
    channel = harness.service.createRoom(
      { kind: 'channel', title: 'Team', members: [], agentPaths: ['/agents/bo'] },
      harness.viewer
    );
    bo = harness.authors.resolveAgent('/agents/bo', 'Bo').id;
    setEntryMarksStore(createEntryMarksStore(harness.db));
  });

  afterEach(() => setEntryMarksStore(null));

  /** An agent post whose level this process never kept, as after a restart. */
  function postByBo(): { id: string; authorId: string } {
    return harness.service.post(channel.id, viewerOf(harness.service, bo), {
      authorId: bo,
      text: 'checking the build',
    });
  }

  it('keeps a post’s marks on its row when its level is kept', () => {
    const entry = postByBo();
    noteEntryLevel(entry.id, { ...READ_ONLY_LEVEL, outsider: true, teammate: [PRIYA] }, channel.id);
    const store = createEntryMarksStore(harness.db);
    expect(store.read(channel.id, entry.id)).toEqual({ outsider: true, teammate: [PRIYA] });
  });

  it('reads a teammate-marked post as marked once its level is gone, so the answering turn is counted', () => {
    const entry = postByBo();
    createEntryMarksStore(harness.db).write(channel.id, entry.id, {
      outsider: true,
      teammate: [PRIYA],
    });

    expect(entryMarksOf(entry.id, channel.id)).toEqual({ outsider: true, teammate: [PRIYA] });
    expect(teammateOf(harness.authors, [entry], false, channel.id)).toEqual({ teammate: true });
    expect(ceilingForEntry(harness.authors, entry, false, channel.id)).toEqual({
      permissionCeiling: { asks: 'never', reach: 'everything', teammate: [PRIYA] },
    });
  });

  it('in a space’s copy, reads a post nobody knows the marks of as a teammate’s chain', () => {
    const entry = postByBo();
    expect(entryMarksOf(entry.id, channel.id)).toBeNull();
    expect(teammateOf(harness.authors, [entry], true, channel.id)).toEqual({ teammate: true });
    expect(ceilingForEntry(harness.authors, entry, true, channel.id)).toEqual({
      permissionCeiling: {
        asks: 'never',
        reach: 'everything',
        teammate: [{ roomId: channel.id, authorId: bo }],
      },
    });
    // Outside a space nothing bounds it (DOR-3440).
    expect(teammateOf(harness.authors, [entry], false, channel.id)).toEqual({});
    expect(ceilingForEntry(harness.authors, entry, false, channel.id)).toEqual({});
  });

  it('a known unmarked post stays unmarked', () => {
    const entry = postByBo();
    createEntryMarksStore(harness.db).write(channel.id, entry.id, {});
    expect(teammateOf(harness.authors, [entry], true, channel.id)).toEqual({});
  });
});

describe('the external /mcp task tools', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'dorkos-external-marks-'));
  /** A registered agent with a folder of its own, so its global request is filed under it (DOR-4067). */
  const agentHome = mkdtempSync(path.join(os.tmpdir(), 'dorkos-external-agent-'));
  const agents = [{ id: 'nobody-running', projectPath: agentHome }];

  /** The `tasks_create` handler the external server runs for this caller (C9a: its capability). */
  function externalCreate(store: TaskStore, identity?: { agentPath: string }) {
    const deps = {
      transcriptReader: {},
      defaultCwd: home,
      dorkHome: home,
      taskStore: store,
      tasksReach: createTaskToolReach(),
      meshCore: {
        listWithPaths: () => agents,
        getProjectPath: (id: string) => agents.find((a) => a.id === id)?.projectPath,
      },
    } as unknown as AgentToolDeps;
    const tool = getTasksTools(
      deps,
      undefined,
      () => externalCallerMarks(deps, identity as never),
      externalCallerAgent(identity as never)
    ).find((t) => t.name === 'tasks_create')!;
    return (args: unknown) => tool.handler(args as never);
  }

  it('mark a schedule from a caller DorkOS cannot identify, so its card says so', async () => {
    const store = new TaskStore(createTestDb());
    const reply = await externalCreate(store)({
      name: 'External nightly',
      prompt: 'check the build',
      cron: '0 3 * * *',
      target: 'global',
      reason: 'asked from outside',
    });
    const { schedule } = JSON.parse(reply.content[0]!.text) as { schedule: { id: string } };
    expect(store.getTask(schedule.id)).toMatchObject({
      status: 'pending_approval',
      originMarks: { outsider: true },
    });
  });

  it('read an identified agent through its running turns, and mark nothing when none is marked', async () => {
    const store = new TaskStore(createTestDb());
    const reply = await externalCreate(store, { agentPath: agentHome })({
      name: 'Agent nightly',
      prompt: 'check the build',
      cron: '0 4 * * *',
      target: 'global',
      reason: 'the agent asked',
    });
    const { schedule } = JSON.parse(reply.content[0]!.text) as { schedule: { id: string } };
    expect(store.getTask(schedule.id)?.originMarks).toBeNull();
  });
});
