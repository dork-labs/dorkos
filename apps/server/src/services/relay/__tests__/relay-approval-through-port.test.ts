/**
 * W9 (DOR-5296): a chat platform's approval (a Telegram click on a card) goes
 * through the turn port's answer, and decides exactly what it decided when the
 * relay asked the runtime itself (O18). The relay's real adapter and approval
 * handler, over the port-backed stand-in and the real answer path; only the
 * runtimes underneath are doubles.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  ClaudeCodeAdapter,
  type AgentRuntimeLike,
  type MessageHandler,
  type RelayAdapter,
  type RelayPublisher,
  type TraceStoreLike,
} from '@dorkos/relay';
import type { RelayEnvelope } from '@dorkos/shared/relay-schemas';
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import {
  setComputerTurnPort,
  type ComputerTurnPort,
} from '../../session/turn-port/computer-face.js';
import { answerRunTurnWith } from '../../session/turn-port/intents/answer-run-turn.js';
import { holdRunStopper } from '../../session/turn-port/run-events.js';
import { installRunRecord, uninstallRunRecord } from '../../runs/index.js';
import { answerChatTurn } from '../../runs/intents/answer-chat-turn.js';
import type { RunStore } from '../../runs/run-store.js';
import {
  portBackedRuntime,
  RelayTurnNotes,
  setRelayTurnAnswer,
  type RelayHeldRuntime,
} from '../relay-turns/port-runtime.js';

const CHAT = 'chat-demo-telegram-approval';
/** The id the runtime names the chat by now, after its first turn's rename. */
const RUNTIME_CHAT = 'chat-demo-telegram-renamed';
/** The principal the Telegram adapter publishes a person's click as. */
const TELEGRAM = 'relay.system.approval-bridge.telegram.tg-main';

/** A runtime's three answer methods; it holds the card when `holds`. */
function answerRuntime(holds = true) {
  return {
    type: 'claude-code',
    approveTool: vi.fn((..._args: unknown[]) => holds),
    submitAnswers: vi.fn(() => false),
    submitElicitation: vi.fn(() => false),
  };
}

/** A Telegram click on the card for `tc-1`. */
function click(approved: boolean): RelayEnvelope {
  return {
    id: `click-${String(approved)}`,
    subject: 'relay.system.approval.telegram',
    from: TELEGRAM,
    replyTo: 'relay.human.telegram.tg-main.42',
    budget: { hopCount: 1, maxHops: 5, ancestorChain: [], ttl: Date.now() + 60_000 },
    createdAt: new Date().toISOString(),
    payload: {
      type: 'approval_response',
      toolCallId: 'tc-1',
      sessionId: CHAT,
      approved,
      respondedBy: '145223',
      platform: 'telegram',
    },
  } as unknown as RelayEnvelope;
}

let runs: RunStore;
let portRuntime: ReturnType<typeof answerRuntime>;
let adapters: RelayAdapter[];
let letGo: (() => void) | undefined;

beforeEach(() => {
  runs = installRunRecord(createTestDb(), {
    epoch: '01BOOTEPOCHRELAYAPPROVAL00',
    ownerHolds: () => true,
  });
  portRuntime = answerRuntime();
  adapters = [];
  setComputerTurnPort({
    answer: answerRunTurnWith(async () => portRuntime),
  } as unknown as ComputerTurnPort);
  // As startup wires it (`startup/relay-adapters.ts`).
  setRelayTurnAnswer(answerChatTurn);
});

afterEach(async () => {
  for (const adapter of adapters) await adapter.stop();
  letGo?.();
  letGo = undefined;
  setRelayTurnAnswer(undefined);
  setComputerTurnPort(undefined);
  uninstallRunRecord();
});

/** The relay's built-in adapter over `held`, and the approval handler it subscribed. */
async function approvalsOver(held: AgentRuntimeLike): Promise<MessageHandler> {
  let handler: MessageHandler | undefined;
  const relay = {
    publish: vi.fn().mockResolvedValue({ messageId: 'r-1', deliveredTo: 1 }),
    onSignal: vi.fn(() => () => {}),
    subscribe: vi.fn((pattern: string, heard: MessageHandler) => {
      if (pattern === 'relay.system.approval.>') handler = heard;
      return () => {};
    }),
  } as unknown as RelayPublisher;
  const adapter = new ClaudeCodeAdapter(
    'claude-code',
    {},
    {
      agentManager: held,
      agentRuntimes: new Map([['claude-code', held]]),
      traceStore: { insertSpan: vi.fn(), updateSpan: vi.fn() } as unknown as TraceStoreLike,
      approvalAuthorizer: () => true,
    }
  );
  await adapter.start(relay);
  adapters.push(adapter);
  return handler!;
}

/** The stand-in the server hands the relay, over the runtime it was given. */
function standIn(inner: ReturnType<typeof answerRuntime>): AgentRuntimeLike {
  return portBackedRuntime(inner as unknown as RelayHeldRuntime, 'claude-code', {
    port: () => undefined,
    notes: new RelayTurnNotes(),
    originOf: () => ({ kind: 'relay-binding' }),
    agentIdOf: async () => undefined,
    chats: { isBound: async () => true, forgetUnstarted: async () => {} },
  });
}

/** A run the port started, its turn running here, as the dispatcher holds it. */
function portStartedTurn(): void {
  let run = runs.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  run = runs.move(run, 'starting', runs.lease());
  run = runs.move(run, 'started', { runtime: 'claude-code', runtimeTurnRef: 1 });
  run = runs.move(run, 'running');
  const stop = async (): Promise<InterruptReceipt> => ({
    outcome: 'acked',
    runtime: 'claude-code',
  });
  letGo = holdRunStopper(run.id, stop, () => RUNTIME_CHAT);
}

describe('a Telegram click on an approval card, through the turn port', () => {
  it.each([true, false])(
    'decides approved=%s exactly as the relay did itself',
    async (approved) => {
      // Before W9: the relay's handler asked the runtime it held directly.
      const before = answerRuntime();
      await approvalsOver(before as unknown as AgentRuntimeLike).then((heard) =>
        heard(click(approved))
      );
      await vi.waitFor(() => expect(before.approveTool).toHaveBeenCalledOnce());

      // Now: the same click, through the stand-in and the port's answer.
      const inner = answerRuntime();
      (await approvalsOver(standIn(inner)))(click(approved));
      await vi.waitFor(() => expect(inner.approveTool).toHaveBeenCalledOnce());

      // The same tool call, the same decision; the port adds only an empty options bag.
      expect(inner.approveTool.mock.calls[0]!.slice(0, 3)).toEqual(
        before.approveTool.mock.calls[0]!.slice(0, 3)
      );
      expect(inner.approveTool.mock.calls[0]![3]).toEqual({});
    }
  );

  it('answers a run the port started at the runtime its turn runs on, never the one the relay holds', async () => {
    portStartedTurn();
    const inner = answerRuntime();
    (await approvalsOver(standIn(inner)))(click(true));

    await vi.waitFor(() => expect(portRuntime.approveTool).toHaveBeenCalledOnce());
    expect(portRuntime.approveTool).toHaveBeenCalledWith(RUNTIME_CHAT, 'tc-1', true, {});
    expect(inner.approveTool).not.toHaveBeenCalled();
  });

  it('answers nothing before startup wires the port’s answer: the card stays pending', async () => {
    setRelayTurnAnswer(undefined);
    const inner = answerRuntime();
    (await approvalsOver(standIn(inner)))(click(true));
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));

    expect(inner.approveTool).not.toHaveBeenCalled();
    expect(portRuntime.approveTool).not.toHaveBeenCalled();
  });

  it('asks only the runtime the relay holds when no run the port started is live', async () => {
    const inner = answerRuntime(false);
    (await approvalsOver(standIn(inner)))(click(true));

    await vi.waitFor(() => expect(inner.approveTool).toHaveBeenCalledOnce());
    expect(portRuntime.approveTool).not.toHaveBeenCalled();
  });
});
