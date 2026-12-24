/**
 * @vitest-environment node
 *
 * The task frame on a remote `turn.start` (spec `space-computer-contract`
 * §5.2; the lead's ruling on W15's prompt blocks): a task's start finds its
 * task and task run in the home's task store, and the frame is the home's own
 * agent facts port's answer, carried byte for byte. A frame over its 8,192
 * bytes is never cut short: the start is not sent, and the run is cancelled
 * `too_large`.
 */
import { describe, expect, it } from 'vitest';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import type { Task, TaskRun } from '@dorkos/shared/types';
import { TURN_PROMPT_BLOCK_CAPS, type TurnPromptBlocks } from '@dorkos/shared/wire/turns';
import { buildPromptBlocks } from '../../../services/core/hub-relay/remote-face/prompt-blocks.js';
import {
  RemoteComputerFace,
  type RemoteStart,
} from '../../../services/core/hub-relay/remote-face/remote-face.js';
import type { RulesChannel } from '../../../services/core/hub-relay/rules-copy/home-rules.js';
import { HubFeatureLink } from '../../../services/core/session-relay/wire-clients/hub-features.js';
import { remoteHandOverStep } from '../../../services/runs/remote-runs/remote-outcome.js';
import { agentFacts } from '../../agent-facts.js';
import { taskOfStart } from '../remote-hand-over.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';
const TASK_RUN = '01KJXYKJYW4N8QGQ5W4GB6YT01';
const HERE = 'computer-1';

const TASK = {
  id: 'task-1',
  name: 'Morning inbox sweep',
  cron: '0 8 * * *',
  agentId: AGENT,
  permissionMode: 'acceptEdits',
} as Task;
const TASK_RUN_ROW = { id: TASK_RUN, scheduleId: TASK.id, trigger: 'scheduled' } as TaskRun;

/** The home's task store, holding one task and its run. */
const store = {
  getRun: (id: string) => (id === TASK_RUN ? TASK_RUN_ROW : null),
  getTask: (id: string) => (id === TASK.id ? TASK : null),
};

/** A task's start, as `task-turns.ts` makes it: its task settings, its task run as `originRef`. */
const TASK_START: TurnStartRequest = {
  runId: RUN,
  attempt: 1,
  sessionId: '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b',
  agentId: AGENT,
  content: 'Sweep the inbox.',
  origin: { kind: 'schedule' },
  originRef: `dork:run:${TASK_RUN}`,
  wireOrigin: 'task',
  tier: 'owner',
  task: { permissionMode: 'acceptEdits' },
};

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

/** A start whose blocks the home's port builds at send time, with the task the store names. */
function startFor(task: { task: Task; run: TaskRun } | undefined): RemoteStart {
  return {
    request: TASK_START,
    promptFacts: { tasksEnabled: true, relayEnabled: false, memoryBenched: false },
    blocks: () =>
      buildPromptBlocks(agentFacts, {
        request: TASK_START,
        computerId: HERE,
        placement: () => null,
        ...(task ? { task } : {}),
      }),
    copy: { computerId: HERE, agentId: AGENT, runId: RUN, sessionId: 'x', phase: 'turn' },
  };
}

/** A face whose rules copies are always acknowledged. */
const faceOver = (channel: RulesChannel) =>
  new RemoteComputerFace({
    channel: () => channel,
    latest: () => null,
    rules: { putRules: async () => ({ ok: true, version: 1 }) },
  });

/** What the computer's own reader takes from one `turn.start` frame. */
function decodedOnComputer(text: string): TurnPromptBlocks {
  const link = new HubFeatureLink(
    [...SESSION_RELAY_FEATURES, 'turn.start', 'turn.start.run'],
    'agent-computer'
  );
  link.read(JSON.stringify({ type: 'features', features: ['turn.start', 'turn.start.run'] }));
  const read = link.read(text);
  if (read.kind !== 'turn') throw new Error(`The computer read ${read.kind}, not a turn start`);
  return read.frame.request.blocks;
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
});

describe('the task frame on the wire', () => {
  it('reaches the computer byte for byte as the home’s agent facts port renders it', async () => {
    const task = taskOfStart(store, TASK_START)!;
    const { channel, frames } = recordingChannel();
    await expect(faceOver(channel).start(startFor(task))).resolves.toMatchObject({
      kind: 'answered',
    });
    const decoded = decodedOnComputer(frames.find((text) => text.includes('"turn.start"'))!);
    expect(decoded.taskAppend).toBe(agentFacts.taskAppend(TASK, TASK_RUN_ROW));
    expect(decoded.taskAppend).toContain('Job: Morning inbox sweep');
  });

  it('is never cut short: a frame over 8,192 bytes sends nothing, and the run is cancelled too_large', async () => {
    const long = { ...TASK, name: 'x'.repeat(TURN_PROMPT_BLOCK_CAPS.taskAppend) };
    const { channel, frames } = recordingChannel();
    const outcome = await faceOver(channel).start(startFor({ task: long, run: TASK_RUN_ROW }));
    expect(outcome).toEqual({ kind: 'not_sent', why: 'too_large' });
    expect(frames).toEqual([]);
    expect(remoteHandOverStep(outcome, false)).toEqual({ kind: 'cancel', why: 'too_large' });
  });
});
