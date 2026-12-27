/**
 * W9 (DOR-5296): startup connects a chat platform's approval to the turn
 * port's answer. `startRelayAdapters`, as `start()` calls it, wires
 * `answerChatTurn` into the relay's port-backed runtimes; a Telegram click on
 * the built-in adapter the real factory builds then reaches the computer face
 * for a run the port started. Before startup runs, the same click answers
 * nothing. Real run record and factory; the relay bus and runtimes are doubles.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AdapterConfig, MessageHandler, RelayPublisher, TraceStoreLike } from '@dorkos/relay';
import type { RelayEnvelope } from '@dorkos/shared/relay-schemas';
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { createAdapter } from '../../services/relay/adapter-factory.js';
import {
  setRelayAgentLookup,
  setRelayTurnAnswer,
  setRelayTurnPort,
} from '../../services/relay/relay-turns/port-runtime.js';
import { installRunRecord, uninstallRunRecord } from '../../services/runs/index.js';
import type { RunStore } from '../../services/runs/run-store.js';
import {
  setComputerTurnPort,
  type ComputerTurnPort,
} from '../../services/session/turn-port/computer-face.js';
import { answerRunTurnWith } from '../../services/session/turn-port/intents/answer-run-turn.js';
import { holdRunStopper } from '../../services/session/turn-port/run-events.js';
import { logger } from '../../lib/logger.js';
import { startRelayAdapters, type RelayAdaptersStartupDeps } from '../relay-adapters.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../services/rooms/reseat/required-launch-store.js';

const CHAT = 'chat-demo-startup-approval';

let home: string;
let runs: RunStore;
let runtime: FakeAgentRuntime;
let portRuntime: { approveTool: ReturnType<typeof vi.fn<(...args: unknown[]) => boolean>> };
let letGo: (() => void) | undefined;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-relay-wiring-'));
  const db = createTestDb();
  runs = installRunRecord(db, { epoch: '01BOOTEPOCHRELAYWIRING0000', ownerHolds: () => true });
  runtime = new FakeAgentRuntime('claude-code');
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(runtime);
  runtimeRegistry.setDefault('claude-code');
  portRuntime = { approveTool: vi.fn((..._args: unknown[]) => true) };
  setComputerTurnPort({
    answer: answerRunTurnWith(async () => ({
      ...portRuntime,
      submitAnswers: () => false,
      submitElicitation: () => false,
    })),
  } as unknown as ComputerTurnPort);
  // A boot that has not reached the relay yet.
  setRelayTurnAnswer(undefined);
  // The adapter manager below runs over doubles; its own start-up may log.
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  letGo?.();
  letGo = undefined;
  setRelayTurnAnswer(undefined);
  setRelayTurnPort(() => undefined);
  setRelayAgentLookup(() => undefined);
  setComputerTurnPort(undefined);
  uninstallRunRecord();
  fs.rmSync(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** Startup's relay step, as `start()` calls it, over doubles of the bus and stores. */
async function startupRelayStep(): Promise<void> {
  const bus = {
    publish: vi.fn().mockResolvedValue({ messageId: 'r-1', deliveredTo: 0 }),
    subscribe: vi.fn(() => () => {}),
    onSignal: vi.fn(() => () => {}),
    signal: vi.fn(),
    setAdapterContextBuilder: vi.fn(),
    setInitiateConsentGate: vi.fn(),
    setChatNoticeTargetResolver: vi.fn(),
  };
  const manager = await startRelayAdapters({
    relayEnabled: true,
    relayCore: bus,
    adapterRegistry: { get: () => undefined, list: () => [], shutdown: async () => {} },
    traceStore: { insertSpan: vi.fn(), updateSpan: vi.fn() },
    relayAgentRuntime: runtimeRegistry.get('claude-code'),
    claudeRuntime: null,
    dorkHome: home,
    db: createTestDb(),
    taskStore: undefined,
    activityService: {},
    meshCore: undefined,
    roomService: {},
    roomStore: {},
    roomAuthors: {},
    roomBridges: {},
    resolveOperatorAuthorId: () => undefined,
    resolveOperatorDisplayName: () => undefined,
  } as unknown as RelayAdaptersStartupDeps);
  // Only the wiring is under test: the manager it built over doubles stops now.
  await manager?.shutdown();
}

/** The built-in adapter the real factory builds, and the approval handler it subscribed. */
async function builtInApprovals(): Promise<MessageHandler> {
  let handler: MessageHandler | undefined;
  const adapter = await createAdapter(
    {
      id: 'claude-code',
      type: 'claude-code',
      enabled: true,
      builtin: true,
      config: {},
    } as AdapterConfig,
    {
      agentRuntimes: new Map([['claude-code', runtimeRegistry.get('claude-code')]]),
      traceStore: { insertSpan: vi.fn(), updateSpan: vi.fn() } as unknown as TraceStoreLike,
      approvalAuthorizer: () => true,
    },
    path.join(home, 'adapters.json')
  );
  await adapter!.start({
    publish: vi.fn().mockResolvedValue({ messageId: 'r-1', deliveredTo: 1 }),
    onSignal: vi.fn(() => () => {}),
    subscribe: vi.fn((pattern: string, heard: MessageHandler) => {
      if (pattern === 'relay.system.approval.>') handler = heard;
      return () => {};
    }),
  } as unknown as RelayPublisher);
  return handler!;
}

/** A Telegram click on the card for `tc-1`. */
function click(): RelayEnvelope {
  return {
    id: 'click-1',
    subject: 'relay.system.approval.telegram',
    from: 'relay.system.approval-bridge.telegram.tg-main',
    replyTo: 'relay.human.telegram.tg-main.42',
    budget: { hopCount: 1, maxHops: 5, ancestorChain: [], ttl: Date.now() + 60_000 },
    createdAt: new Date().toISOString(),
    payload: {
      type: 'approval_response',
      toolCallId: 'tc-1',
      sessionId: CHAT,
      approved: true,
      respondedBy: '145223',
      platform: 'telegram',
    },
  } as unknown as RelayEnvelope;
}

/** A run the port started, its turn running here. */
function portStartedTurn(): void {
  let run = runs.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  run = runs.move(run, 'starting', runs.lease());
  run = runs.move(run, 'started', { runtime: 'claude-code', runtimeTurnRef: 1 });
  run = runs.move(run, 'running');
  const stop = async (): Promise<InterruptReceipt> => ({
    outcome: 'acked',
    runtime: 'claude-code',
  });
  letGo = holdRunStopper(run.id, stop, () => CHAT);
}

/** Let the handler's awaited answer settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

it('startup connects a Telegram approval to the turn port’s answer', async () => {
  portStartedTurn();
  const approvals = await builtInApprovals();

  // Before the relay step: the click answers nothing.
  approvals(click());
  await settle();
  expect(portRuntime.approveTool).not.toHaveBeenCalled();
  expect(runtime.approveTool).not.toHaveBeenCalled();

  await startupRelayStep();
  approvals(click());

  // Through answerChatTurn: the port-started run is answered at the computer face.
  await vi.waitFor(() =>
    expect(portRuntime.approveTool).toHaveBeenCalledWith(CHAT, 'tc-1', true, {})
  );
  expect(runtime.approveTool).not.toHaveBeenCalled();
});
