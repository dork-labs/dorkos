/**
 * W9 (DOR-5296): every answer to a person's ask goes through the turn port's
 * `answer`, and falls back to the chat's runtime only for a turn the port did
 * not start (spec `turns-survive-restarts` §3.1, §3.6 item 3). Either way the
 * runtime is told exactly what its callers told it before (O18). Real SQLite;
 * the computer face is the real one over a stand-in runtime.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import type { TurnAnswer } from '@dorkos/shared/turn-answer';
import {
  setComputerTurnPort,
  type ComputerTurnPort,
} from '../../session/turn-port/computer-face.js';
import { answerRunTurnWith } from '../../session/turn-port/intents/answer-run-turn.js';
import { holdRunStopper } from '../../session/turn-port/run-events.js';
import { installRunRecord, uninstallRunRecord } from '../index.js';
import { answerChatTurn } from '../intents/answer-chat-turn.js';
import type { RunStore, TurnRun } from '../run-store.js';

const CHAT = 'chat-demo-answer-through-port';
/** The id the runtime names the chat by now, after a first turn's rename. */
const RUNTIME_CHAT = 'chat-demo-answer-renamed';

/** A runtime's three answer methods, each answering yes. */
function answerRuntime() {
  return {
    approveTool: vi.fn(() => true),
    submitAnswers: vi.fn(() => true),
    submitElicitation: vi.fn(() => true),
  };
}

let runs: RunStore;
let portRuntime: ReturnType<typeof answerRuntime>;
let chatRuntime: ReturnType<typeof answerRuntime>;
let letGo: (() => void) | undefined;

beforeEach(() => {
  runs = installRunRecord(createTestDb(), {
    epoch: '01BOOTAAAAAAAAAAAAAAAAAAAA',
    ownerHolds: () => true,
  });
  portRuntime = answerRuntime();
  chatRuntime = answerRuntime();
  setComputerTurnPort({
    answer: answerRunTurnWith(async () => portRuntime),
  } as unknown as ComputerTurnPort);
});

afterEach(() => {
  letGo?.();
  letGo = undefined;
  setComputerTurnPort(undefined);
  uninstallRunRecord();
});

/** A `running` run of the chat, by legal moves only. */
function runningRun(): TurnRun {
  let run = runs.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  run = runs.move(run, 'starting', runs.lease());
  run = runs.move(run, 'started', { runtime: 'test-mode', runtimeTurnRef: 1 });
  return runs.move(run, 'running');
}

/** The run's turn running here, as the dispatcher holds it. */
function turnRunsHere(run: TurnRun): void {
  const stop = async (): Promise<InterruptReceipt> => ({ outcome: 'acked', runtime: 'test-mode' });
  letGo = holdRunStopper(run.id, stop, () => RUNTIME_CHAT);
}

describe('answerChatTurn', () => {
  it('answers a run the port started through the computer face, never the caller’s runtime', async () => {
    turnRunsHere(runningRun());

    await expect(
      answerChatTurn(CHAT, 'tc-1', { kind: 'tool', approved: true }, chatRuntime)
    ).resolves.toBe(true);

    // At the id the runtime names the chat by now.
    expect(portRuntime.approveTool).toHaveBeenCalledWith(RUNTIME_CHAT, 'tc-1', true, {});
    expect(chatRuntime.approveTool).not.toHaveBeenCalled();
  });

  it('asks the caller’s runtime at once for a turn the port did not start', () => {
    runningRun();
    chatRuntime.approveTool.mockReturnValue(false);

    // A plain answer, not a promise: no pause between the caller's last check and the answer.
    expect(answerChatTurn(CHAT, 'tc-1', { kind: 'tool', approved: true }, chatRuntime)).toBe(false);
    expect(chatRuntime.approveTool).toHaveBeenCalledWith(CHAT, 'tc-1', true, {});
    expect(portRuntime.approveTool).not.toHaveBeenCalled();
  });

  it('asks the caller’s runtime when the chat has no run at all', () => {
    expect(
      answerChatTurn(CHAT, 'q-1', { kind: 'question', answers: { 0: 'Blue' } }, chatRuntime)
    ).toBe(true);
    expect(chatRuntime.submitAnswers).toHaveBeenCalledWith(CHAT, 'q-1', { 0: 'Blue' }, {});
  });

  // O18: each kind reaches the runtime with exactly the call its caller made before.
  const PARITY: [string, TurnAnswer, keyof ReturnType<typeof answerRuntime>, unknown[]][] = [
    [
      'a yes, standing',
      {
        kind: 'tool',
        approved: true,
        alwaysAllow: true,
        alwaysAllowBreadth: 'tool',
        answeredBy: 'Kit',
      },
      'approveTool',
      [CHAT, 'tc-1', true, { alwaysAllow: true, alwaysAllowBreadth: 'tool', answeredBy: 'Kit' }],
    ],
    [
      'a no, with a reason',
      { kind: 'tool', approved: false, denyReason: 'Not that file' },
      'approveTool',
      [CHAT, 'tc-1', false, { denyReason: 'Not that file' }],
    ],
    [
      'a question',
      { kind: 'question', answers: { 0: 'Blue' }, answeredBy: 'Kit' },
      'submitAnswers',
      [CHAT, 'tc-1', { 0: 'Blue' }, { answeredBy: 'Kit' }],
    ],
    [
      'a form',
      { kind: 'elicitation', action: 'accept', content: { name: 'Demo' } },
      'submitElicitation',
      [CHAT, 'tc-1', 'accept', { name: 'Demo' }, {}],
    ],
  ];

  for (const [name, response, method, call] of PARITY) {
    it(`gives the runtime ${name} exactly as before, whichever way it goes`, async () => {
      answerChatTurn(CHAT, 'tc-1', response, chatRuntime);
      expect(chatRuntime[method]).toHaveBeenCalledWith(...call);

      turnRunsHere(runningRun());
      await answerChatTurn(CHAT, 'tc-1', response, chatRuntime);
      expect(portRuntime[method]).toHaveBeenCalledWith(RUNTIME_CHAT, ...call.slice(1));
    });
  }
});
