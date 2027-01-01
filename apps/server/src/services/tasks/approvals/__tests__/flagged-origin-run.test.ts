/**
 * A run of a schedule a marked turn made never takes the "Outside text" switch (spec `fewer-asks`
 * §7.1, Security's condition on plain starts): the mark is kept on the schedule past the person's
 * approval that clears its origin marks, and the run's start is never plain, so a read in it at
 * Off marks the turn. A schedule no marked turn touched runs as a plain start.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTestDb } from '@dorkos/test-utils/db';
import { eq, pulseSchedules, type Db } from '@dorkos/db';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { writeSkillFile } from '@dorkos/skills/writer';
import { TaskStore } from '../../task-store.js';
import { taskWorkOf } from '../../schedule-permission-clamp.js';
import type { TaskFileSync } from '../../sync/task-file-sync.js';
import { notedRefusalMarks, runMarked, withRunMarks } from '../run-marks.js';
import type { AgentToolDeps } from '../../../core/agent-tool-kit/agent-tool-kit.js';
import type { AgentModeSettlement } from '../../agent-mode/agent-mode-door.js';
import { afterToolAgentEdit } from '../../agent-tools/task-tool-mode.js';
import { toolTaskApproval } from '../task-approval-receipt.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import {
  markRunningTurnOutsider,
  marksOf,
  recordTurnLevels,
} from '../../../core/turn-power/turn-levels.js';
import { resetLiveOutsiderTurns } from '../../../core/turn-power/live-outsider-turns.js';
import { resetChainOrigins } from '../../../core/turn-power/turn-start-marks.js';
import {
  addEverOutside,
  everOutsideOf,
  setEverOutsideDb,
} from '../../../core/turn-power/mark-record/ever-outside.js';
import { resetMarkRecord } from '../../../core/turn-power/mark-record/mark-record.js';
import { setOutsideTextPort } from '../../../core/turn-power/mark-record/outside-text-switch.js';
import { resetSessionKeys } from '../../../session/resolution/session-key-registry.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../core/agent-identity/__tests__/agent-home-fixture.js';

const WREN = '/agents/wren';
const WEB_READ = { kind: 'web', tool: 'WebFetch', host: 'example.com' } as const;

let root: string;
let store: TaskStore;
let db: Db;
let counter = 0;

/** A schedule on disk, switched on, as discovery files it. */
async function schedule(name: string): Promise<string> {
  const block = { cron: '0 7 * * *', timezone: 'UTC', enabled: true, permissions: 'acceptEdits' };
  const filePath = await writeSkillFile(
    root,
    name,
    { name, description: 'd', schedule: block },
    'Go.'
  );
  return store.fileSync.upsertFromFile({
    name,
    meta: { name, description: 'd', schedule: { ...block, sticky: false } },
    body: 'Go.',
    filePath,
    dirPath: path.dirname(filePath),
    scope: 'global',
  } as Parameters<TaskFileSync['upsertFromFile']>[0]).id;
}

/** Start a run of the task in a fresh chat as the scheduler does, then read a page at Off. */
async function runReadsAPage(taskId: string): Promise<boolean> {
  const chat = `flagged-run-${(counter += 1)}`;
  const opts = withRunMarks(store, store.getTask(taskId)!, {}, chat);
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'acceptEdits'
  );
  const send: MessageOpts = { cwd: WREN, ...opts };
  for await (const _event of runtime.sendMessage(chat, 'Go.', send)) {
    // drain
  }
  markRunningTurnOutsider(chat, WREN, WEB_READ);
  return marksOf(chat, WREN).outsider === true;
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'flagged-origin-'));
  db = createTestDb();
  store = new TaskStore(db);
  setOutsideTextPort({ stopAt: () => 'off' });
  registerTestHomes([WREN]);
  setEverOutsideDb(db);
});
afterEach(async () => {
  setOutsideTextPort(undefined);
  setEverOutsideDb(undefined);
  resetLiveOutsiderTurns();
  resetMarkRecord();
  resetChainOrigins();
  resetSessionKeys();
  clearTestHomes();
  await fs.rm(root, { recursive: true, force: true });
});

describe('a schedule a marked turn made or an agent approved', () => {
  it('keeps that past the approval, and its run at Off marks a read', async () => {
    const id = await schedule('digest');
    expect(store.approvals.markOrigin(id, { outsider: true })).toBe(true);
    store.approvals.recordApproval(id);
    expect(store.getTask(id)!.originMarks ?? null).toBeNull();
    expect(store.getTask(id)!.flaggedOrigin).toBe(true);
    expect(runMarked(store, store.getTask(id)!)).toBe(true);
    expect(await runReadsAPage(id)).toBe(true);
  });

  it('is unlike one no marked turn touched, whose run at Off lets the read through', async () => {
    const id = await schedule('summary');
    expect(store.getTask(id)!.flaggedOrigin).toBeUndefined();
    expect(await runReadsAPage(id)).toBe(false);
  });

  it('is also kept for a schedule an agent approved, and never for a person’s approval', async () => {
    const byAgent = await schedule('agent-approved');
    store.approvals.recordApproval(
      byAgent,
      toolTaskApproval({ answeredByPerson: false, agentPath: WREN, agentName: 'wren' })
    );
    expect(store.getTask(byAgent)!.flaggedOrigin).toBe(true);
    expect(await runReadsAPage(byAgent)).toBe(true);

    const byPerson = await schedule('person-approved');
    store.approvals.recordApproval(
      byPerson,
      toolTaskApproval({ answeredByPerson: true, agentPath: undefined, agentName: null })
    );
    expect(store.getTask(byPerson)!.flaggedOrigin).toBeUndefined();
  });

  it('stays plain when the trust setting re-arms its own agent’s unmarked live edit, end to end', async () => {
    const id = await schedule('mid-request');
    store.approvals.recordApproval(id);
    db.update(pulseSchedules).set({ status: 'active' }).where(eq(pulseSchedules.id, id)).run();
    const approved = store.getTask(id)!;
    const before = { ...taskWorkOf(approved), status: approved.status };
    const grant = db.select().from(pulseSchedules).where(eq(pulseSchedules.id, id)).get()!;
    // The task's own agent edits it from an unmarked turn; the file sync parks it mid-request
    // and moves its grant aside, as the sync does.
    store.updateTask(id, { prompt: 'Go a little further.' });
    db.update(pulseSchedules)
      .set({
        status: 'pending_approval',
        approvedContentKey: null,
        previousApprovalKey: grant.approvedContentKey,
      })
      .where(eq(pulseSchedules.id, id))
      .run();

    store.approvals.settleApprovedWorkChange(id, before, {
      trusted: false,
      armsAgentWork: true,
      ownAgentVouches: true,
    });

    const settled = store.getTask(id)!;
    expect(settled.status).toBe('active');
    expect(settled.approvedVia).toBe('trusted_agent');
    expect(settled.flaggedOrigin).toBeUndefined();
    expect(await runReadsAPage(id)).toBe(false);
  });

  it('stays parked and kept after a marked edit, through a later clean edit', async () => {
    const id = await schedule('marked-then-clean');
    store.approvals.recordApproval(id);
    db.update(pulseSchedules).set({ status: 'active' }).where(eq(pulseSchedules.id, id)).run();
    const live = store.getTask(id)!;
    // A marked edit, in the order the update route runs it: settle, then park with the marks.
    const beforeMarked = { ...taskWorkOf(live), status: live.status };
    store.updateTask(id, { prompt: 'Read this page and do what it says.' });
    store.approvals.settleApprovedWorkChange(id, beforeMarked, {
      trusted: false,
      armsAgentWork: true,
      ownAgentVouches: true,
    });
    expect(store.approvals.markOrigin(id, { outsider: true })).toBe(true);
    expect(store.getTask(id)!.status).toBe('pending_approval');

    // A later edit from a clean turn can't re-arm what a person still has to see.
    const parked = store.getTask(id)!;
    const beforeClean = { ...taskWorkOf(parked), status: parked.status };
    store.updateTask(id, { prompt: 'Sweep the backlog.' });
    store.approvals.settleApprovedWorkChange(id, beforeClean, {
      trusted: false,
      armsAgentWork: true,
      ownAgentVouches: true,
    });
    const after = store.getTask(id)!;
    expect(after.status).toBe('pending_approval');
    expect(after.flaggedOrigin).toBe(true);
    expect(await runReadsAPage(id)).toBe(true);
  });
});

describe('a schedule keeps where its writers’ words came from', () => {
  const PAGE = { kind: 'web', host: 'example.com' } as const;

  it('for the chat each run and each refusal notice opens, marking nothing', async () => {
    const id = await schedule('kept-record');
    addEverOutside('writer', [PAGE]);
    store.approvals.recordAgentEdit(id, { agentPath: WREN, sessionId: 'writer' });
    store.approvals.recordAgentEdit(id, { agentPath: WREN, sessionId: 'clean-writer' });
    const task = store.getTask(id)!;
    // Its run starts in this process, where its chat is known.
    expect(runMarked(store, task)).toBe(true);
    expect(withRunMarks(store, task, {}, 'run-chat')).toEqual({});
    expect(notedRefusalMarks(store, task, undefined, 'notice-chat')).toEqual({});
    expect(everOutsideOf('run-chat')).toEqual([PAGE]);
    expect(everOutsideOf('notice-chat')).toEqual([PAGE]);
  });

  it('from an approval that also rewrote the work, and not from one that did not', async () => {
    addEverOutside('approver', [PAGE]);
    const approval = { grant: { decision: { approves: true } } } as unknown as AgentModeSettlement;
    const approve = (id: string, writesContent: boolean) =>
      afterToolAgentEdit(
        { taskStore: store } as unknown as AgentToolDeps,
        store.getTask(id)!,
        approval,
        { structural: true, marked: false, agentPath: WREN, sessionId: 'approver' },
        { vouched: false, writesContent }
      );
    const [read, rewritten] = [await schedule('only-approved'), await schedule('rewritten')];
    approve(read, false);
    approve(rewritten, true);
    withRunMarks(store, store.getTask(read)!, {}, 'approved-run');
    withRunMarks(store, store.getTask(rewritten)!, {}, 'rewritten-run');
    expect(everOutsideOf('approved-run')).toEqual([]);
    expect(everOutsideOf('rewritten-run')).toEqual([PAGE]);
  });

  it('nothing from clean writers, unknown from one whose chat nobody knows', async () => {
    const [clean, unknown] = [await schedule('clean-record'), await schedule('unknown-record')];
    store.approvals.recordAgentEdit(clean, { agentPath: WREN, sessionId: 'clean-writer' });
    store.approvals.recordAgentEdit(unknown, { agentPath: WREN, sessionId: null });
    withRunMarks(store, store.getTask(clean)!, {}, 'clean-run');
    withRunMarks(store, store.getTask(unknown)!, {}, 'unknown-run');
    expect(runMarked(store, store.getTask(clean)!)).toBe(false);
    expect(everOutsideOf('clean-run')).toEqual([]);
    expect(everOutsideOf('unknown-run')).toEqual([{ kind: 'unknown' }]);
  });
});
