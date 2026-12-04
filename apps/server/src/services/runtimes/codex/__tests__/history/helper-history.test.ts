import { expect, it, onTestFinished } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  disposeProjector,
  feedProjector,
  getOrCreateProjector,
  SessionEventStore,
  setSessionEventStore,
} from '../../../../session/index.js';
import { CodexRuntime } from '../../codex-runtime.js';
import { CodexThreadMap } from '../../thread-map.js';

async function* events(...frames: StreamEvent[]) {
  yield* frames;
}

function started(taskId: string, description: string, startedAt: number): StreamEvent {
  return {
    type: 'background_task_started',
    data: { taskId, taskType: 'agent', description, startedAt },
  };
}

function progress(taskId: string): StreamEvent {
  return {
    type: 'background_task_progress',
    data: { taskId, toolUses: 2, lastToolName: 'search', durationMs: 50, summary: 'Working' },
  };
}

function done(taskId: string, summary: string): StreamEvent {
  return { type: 'background_task_done', data: { taskId, status: 'completed', summary } };
}

function openChat() {
  const id = 'helper-chat';
  const cwd = '/projects/helpers';
  const db = createTestDb();
  const threadMap = new CodexThreadMap(db);
  threadMap.setThreadId(id, 'parent-thread', cwd);
  const runtime = new CodexRuntime({
    threadMap,
    transport: 'app-server',
    resolveBinary: async () => null,
  });
  const store = new SessionEventStore(db);
  setSessionEventStore(store);
  onTestFinished(async () => {
    await runtime.shutdown();
    disposeProjector(id);
    setSessionEventStore(undefined);
    db.$client.close();
  });
  return { id, cwd, runtime, store };
}

it('reopens owned Codex history with each helper settled where it started, even after a wake', async () => {
  const { id, cwd, runtime } = openChat();
  const projector = getOrCreateProjector(id, cwd, { persist: 'history' });
  await feedProjector(projector, events({ type: 'text_delta', data: { text: 'Ready.' } }));
  await feedProjector(
    projector,
    events(
      { type: 'text_delta', data: { text: 'Checking. ' } },
      started('one', '/research', 1234),
      {
        type: 'tool_call_start',
        data: { toolCallId: 'read', toolName: 'read', status: 'running' },
      },
      started('two', '/review', 5678),
      progress('one'),
      done('two', 'Reviewed'),
      progress('two'),
      {
        type: 'tool_call_end',
        data: { toolCallId: 'read', toolName: 'read', status: 'complete', result: 'Found' },
      },
      { type: 'text_delta', data: { text: 'Waiting.' } }
    ),
    { userMessage: 'Compare', stillLive: () => ['one'] }
  );
  const history = await runtime.getMessageHistory(cwd, id);
  expect(history[2].parts?.[1]).toMatchObject({ taskId: 'one', status: 'running' });

  await feedProjector(projector, events(done('one', 'Checked')));
  // A late progress report is not a restart. Real starts can reuse an id
  // across turns, or within one turn (where the UI uses that id as its key).
  await feedProjector(
    projector,
    events(
      started('two', '/review', 8000),
      progress('two'),
      done('two', 'Obsolete'),
      progress('one'),
      started('two', '/review', 9000),
      done('two', 'Again')
    )
  );
  disposeProjector(id);

  const { messages } = await runtime.getSessionSnapshot({ cwd, permissionMode: 'default' }, id);
  expect(messages.map((row) => row.content)).toEqual([
    'Ready.',
    'Compare',
    'Checking. Waiting.',
    '',
  ]);
  expect(messages[0]).not.toHaveProperty('parts');
  expect.soft(messages[2].parts).toMatchObject([
    { type: 'text', text: 'Checking. ' },
    {
      type: 'background_task',
      taskId: 'one',
      taskType: 'agent',
      startedAt: 1234,
      description: '/research',
      status: 'complete',
      toolUses: 2,
      lastToolName: 'search',
      summary: 'Checked',
    },
    { type: 'tool_call', toolCallId: 'read', status: 'complete', result: 'Found' },
    {
      type: 'background_task',
      taskId: 'two',
      description: '/review',
      status: 'complete',
      summary: 'Reviewed',
    },
    { type: 'text', text: 'Waiting.' },
  ]);
  expect(messages[3].parts).toEqual([
    {
      type: 'background_task',
      taskId: 'two',
      taskType: 'agent',
      description: '/review',
      startedAt: 9000,
      status: 'complete',
      summary: 'Again',
    },
  ]);
});

it('recognizes a legacy helper start but does not persist background shells or orphan updates', async () => {
  const { id, cwd, store, runtime } = openChat();
  store.appendTurn(id, [
    { seq: 1, type: 'turn_start' },
    { seq: 2, type: 'text_delta', text: 'Ready.' },
    {
      seq: 3,
      type: 'subagent_update',
      taskId: 'shell',
      status: 'running',
      taskType: 'bash',
      startedAt: 10,
    },
    { seq: 4, type: 'subagent_update', taskId: 'shell', status: 'running', toolUses: 1 },
    { seq: 5, type: 'turn_end' },
  ]);
  store.appendTurn(id, [
    { seq: 6, type: 'turn_start' },
    { seq: 7, type: 'subagent_update', taskId: 'shell', status: 'complete' },
    { seq: 8, type: 'subagent_update', taskId: 'unknown', status: 'running' },
    { seq: 9, type: 'subagent_update', taskId: 'helper', status: 'running', startedAt: 20 },
    { seq: 10, type: 'subagent_update', taskId: 'helper', status: 'complete' },
    { seq: 11, type: 'turn_end' },
  ]);
  const history = await runtime.getMessageHistory(cwd, id);
  expect(history[0]).not.toHaveProperty('parts');
  expect(history[1].parts).toEqual([
    {
      type: 'background_task',
      taskId: 'helper',
      taskType: 'agent',
      startedAt: 20,
      status: 'complete',
    },
  ]);
});
