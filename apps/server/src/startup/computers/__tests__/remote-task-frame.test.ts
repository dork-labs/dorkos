/**
 * @vitest-environment node
 *
 * The task frame on a remote `turn.start` (spec `space-computer-contract`
 * §5.2; the lead's ruling on W15's prompt blocks): a task's start finds its
 * task and task run in the home's task store, and the frame is the home's own
 * agent facts port's answer, carried byte for byte and once, in
 * `blocks.taskAppend`. A valid task's frame at its most fits; one over its cap
 * is never cut short: the start is not sent, and the run is cancelled
 * `too_large`.
 */
import { describe, expect, it } from 'vitest';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import type { Task, TaskRun } from '@dorkos/shared/types';
import { TURN_PROMPT_BLOCK_CAPS, type TurnStartRun } from '@dorkos/shared/wire/turns';
import { buildPromptBlocks } from '../../../services/core/hub-relay/remote-face/prompt-blocks.js';
import {
  RemoteComputerFace,
  type RemoteStart,
} from '../../../services/core/hub-relay/remote-face/remote-face.js';
import type { RulesChannel } from '../../../services/core/hub-relay/rules-copy/home-rules.js';
import { HubFeatureLink } from '../../../services/core/session-relay/wire-clients/hub-features.js';
import { remoteHandOverStep } from '../../../services/runs/remote-runs/remote-outcome.js';
import { agentFacts } from '../../agent-facts.js';
import { remoteTaskStart, taskOfStart } from '../remote-hand-over.js';
import {
  NO_CARDS,
  ackedRules,
} from '../../../services/core/hub-relay/remote-face/__tests__/face-deps.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';
const TASK_RUN = '01KJXYKJYW4N8QGQ5W4GB6YT01';
const HERE = 'computer-1';
const FRAME_HEADER = '=== TASK SCHEDULER CONTEXT ===';

const TASK = {
  id: 'task-1',
  name: 'Morning inbox sweep',
  cron: '0 8 * * *',
  agentId: AGENT,
  permissionMode: 'acceptEdits',
} as Task;
const TASK_RUN_ROW = { id: TASK_RUN, scheduleId: TASK.id, trigger: 'scheduled' } as TaskRun;

/** The home's task store, holding one task and its run. */
const storeOf = (task: Task) => ({
  getRun: (id: string) => (id === TASK_RUN ? TASK_RUN_ROW : null),
  getTask: (id: string) => (id === task.id ? task : null),
});
const store = storeOf(TASK);

/**
 * A task's start, as `task-turns.ts` makes it: its task settings, its task run
 * as `originRef`, and the scheduler's frame as its `systemPromptAppend`.
 */
const startOfTask = (task: Task): TurnStartRequest => ({
  runId: RUN,
  attempt: 1,
  sessionId: '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b',
  agentId: AGENT,
  content: 'Sweep the inbox.',
  origin: { kind: 'schedule' },
  originRef: `dork:run:${TASK_RUN}`,
  wireOrigin: 'task',
  tier: 'owner',
  systemPromptAppend: agentFacts.taskAppend(task, TASK_RUN_ROW),
  task: { permissionMode: task.permissionMode },
});
const TASK_START = startOfTask(TASK);

/**
 * A valid task with every field its frame shows at its most: a 64-byte slug
 * name (`TaskNameSchema`), and 20 approved reads (`MAX_CONNECTOR_READ_REQUESTS`)
 * with a 64-byte app, a 128-byte operation and 128-byte ids, run at Never ask.
 */
function largestTask(cron: string | null): Task {
  const requests = Array.from(
    { length: 20 },
    (_, i) => `${'a'.repeat(64)}:${'A'.repeat(126)}${String(i).padStart(2, '0')}`
  );
  return {
    ...TASK,
    name: 'a'.repeat(64),
    cron,
    permissionMode: 'dontAsk',
    requestedConnectorReads: requests,
    approvedConnectorReads: requests.map((request) => ({
      request,
      connectionId: 'c'.repeat(128),
      operationRevisionId: 'r'.repeat(128),
      agentId: AGENT,
    })),
  } as Task;
}

/** A computer connection that acknowledges every request and keeps each frame's text. */
function recordingChannel() {
  const frames: string[] = [];
  const channel: RulesChannel = {
    computerId: HERE,
    async sendControl(_features, encode, parse) {
      frames.push(encode('c1')!);
      return { ok: true, body: parse({ accepted: true }) };
    },
  };
  return { channel, frames };
}

/** A task's start as the hand-over sends it, its blocks built by the home's port at send time. */
function startFor(task: Task): RemoteStart {
  const { request, task: found } = remoteTaskStart(storeOf(task), startOfTask(task));
  return {
    request,
    promptFacts: { tasksEnabled: true, relayEnabled: false, memoryBenched: false },
    blocks: () =>
      buildPromptBlocks(agentFacts, {
        request,
        computerId: HERE,
        placement: () => null,
        ...(found ? { task: found } : {}),
      }),
    copy: { computerId: HERE, agentId: AGENT, runId: RUN, sessionId: 'x', phase: 'turn' },
  };
}

/** A face whose rules copies are always acknowledged. */
const faceOver = (channel: RulesChannel) =>
  new RemoteComputerFace({
    channel: () => channel,
    latest: () => null,
    rules: ackedRules(),
    ...NO_CARDS,
  });

/** What the computer's own reader takes from one `turn.start` frame. */
function decodedOnComputer(text: string): TurnStartRun {
  const link = new HubFeatureLink(
    [...SESSION_RELAY_FEATURES, 'turn.start', 'turn.start.run'],
    'agent-computer'
  );
  link.read(JSON.stringify({ type: 'features', features: ['turn.start', 'turn.start.run'] }));
  const read = link.read(text);
  if (read.kind !== 'turn' || read.frame.request.op !== 'turn.start') {
    throw new Error(`The computer read ${read.kind}, not a turn start`);
  }
  return read.frame.request;
}

/** Send a task's start and read what reached the computer. */
async function sendTask(task: Task) {
  const { channel, frames } = recordingChannel();
  const outcome = await faceOver(channel).start(startFor(task));
  const text = frames.find((frame) => frame.includes('"turn.start"'));
  return { outcome, frames, text, decoded: text ? decodedOnComputer(text) : undefined };
}

describe('the task a remote start is for', () => {
  it('is the task run its start names, from the home’s task store, and only for a task’s start', () => {
    expect(taskOfStart(store, TASK_START)).toEqual({ task: TASK, run: TASK_RUN_ROW });
    const { task: _task, ...chat } = TASK_START;
    expect(taskOfStart(store, chat)).toBeUndefined();
    expect(taskOfStart(store, { ...TASK_START, originRef: `dork:session:${TASK_RUN}` })).toBe(
      undefined
    );
    expect(taskOfStart(store, { ...TASK_START, originRef: `dork:run:${RUN}` })).toBeUndefined();
    expect(taskOfStart(undefined, TASK_START)).toBeUndefined();
  });

  it('keeps the scheduler’s frame when the store does not know the run, so it still rides once', () => {
    expect(remoteTaskStart(undefined, TASK_START)).toEqual({ request: TASK_START });
  });
});

describe('the task frame on the wire', () => {
  it('reaches the computer once, in blocks.taskAppend, byte for byte as the home’s port renders it', async () => {
    const { outcome, text, decoded } = await sendTask(TASK);
    expect(outcome).toMatchObject({ kind: 'answered' });
    expect(decoded!.blocks.taskAppend).toBe(agentFacts.taskAppend(TASK, TASK_RUN_ROW));
    expect(decoded!.blocks.taskAppend).toContain('Job: Morning inbox sweep');
    expect(decoded!.run.systemPromptAppend).toBeUndefined();
    expect(text!.split(FRAME_HEADER)).toHaveLength(2);
  });

  it('fits whole for a valid task at its most: every bounded field full, and a 271-byte cron', async () => {
    const encodedBytes = (text: string) => new TextEncoder().encode(JSON.stringify(text)).length;
    expect(encodedBytes(agentFacts.taskAppend(largestTask(null), TASK_RUN_ROW))).toBe(10_490);
    const largest = largestTask(`${'0,'.repeat(131)}0 9 * * *`);
    const frame = agentFacts.taskAppend(largest, TASK_RUN_ROW);
    expect(encodedBytes(frame)).toBe(TURN_PROMPT_BLOCK_CAPS.taskAppend);
    const { outcome, decoded } = await sendTask(largest);
    expect(outcome).toMatchObject({ kind: 'answered' });
    expect(remoteHandOverStep(outcome, false).kind).not.toBe('cancel');
    expect(decoded!.blocks.taskAppend).toBe(frame);
  });

  it('is never cut short: a frame over its cap sends nothing, and the run is cancelled too_large', async () => {
    const long = { ...TASK, name: 'x'.repeat(TURN_PROMPT_BLOCK_CAPS.taskAppend) };
    const { outcome, frames } = await sendTask(long);
    expect(outcome).toEqual({ kind: 'not_sent', why: 'too_large' });
    expect(frames).toEqual([]);
    expect(remoteHandOverStep(outcome, false)).toEqual({ kind: 'cancel', why: 'too_large' });
  });
});
