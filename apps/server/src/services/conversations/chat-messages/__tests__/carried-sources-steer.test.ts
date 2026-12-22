/**
 * A steer carries its sender's sources into the running chat (spec `fewer-asks` §8.2): through the
 * production chat-send wiring, a real `chat_send` with `delivery: 'steer'` into a running turn,
 * the real dispatcher steer path and the real level seam. Only the runtime is a fake.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import * as sessionFacts from '../../../extensions/agent-send/agent-send-defaults.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import {
  resetMessageDispatcher,
  setQueuedChatCeilingResolver,
  setQueuedChatHoldResolver,
} from '../../../session/message-dispatcher.js';
import { setQueuedChatView } from '../../../session/message-queue-store.js';
import { setChatMessageService } from '../chat-message-current.js';
import { ChatMessageStore, setChatMessageStore } from '../chat-message-store.js';
import { wireChatMessaging } from '../chat-message-wiring.js';
import { resetChatStartedTurns } from '../chat-started-turns.js';
import { rowsHoldOf, senderCeilingJson } from '../chat-message-ceiling.js';
import {
  lastTurnLevelOf,
  markRunningTurnOutsider,
  recordTurnLevels,
} from '../../../core/turn-power/turn-levels.js';
import { resetLiveOutsiderTurns } from '../../../core/turn-power/live-outsider-turns.js';
import {
  noteCarriedLaunch,
  resetCarriedSources,
} from '../../../core/turn-power/carried-sources.js';
import { resetChosenTurns } from '../../../core/turn-power/full-autonomy.js';
import { resolveCallPermission } from '../../../core/capabilities/permission-enforcement.js';
import { setShouldAskActivity } from '../../../core/prompts/should-ask.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../core/agent-identity/__tests__/agent-home-fixture.js';

const SENDER = '/agents/sender';
const WORKER = '/agents/worker';
const HELPER = {
  agentPath: '/agents/helper',
  displayName: 'Helper',
  createdAt: '2026-11-19T12:00:00Z',
};
const C = 'connection-c';
const WRITE = { id: 'connectors.execute_write', tier: 'act', area: null } as const;
let counter = 0;
const fresh = (what: string) => `steer-${what}-${(counter += 1)}`;

/** One turn of a chat through the real level seam. */
async function turn(sessionId: string, opts?: MessageOpts) {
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
  for await (const _event of runtime.sendMessage(sessionId, 'hi', opts)) {
    // drain
  }
}

/** Whether a write back to C from this chat raises a card. */
async function writeAsks(sessionId: string) {
  const answer = await resolveCallPermission({
    action: WRITE,
    identity: HELPER,
    sessionId,
    sameSource: {
      connectionId: C,
      toolkit: 'linear',
      classification: 'write',
      writesBackUnasked: true,
    },
  });
  return answer?.state === 'ask';
}

/** The worker's next message to a helper, launched as the dispatcher launches it. */
async function workerMessagesHelper(worker: string): Promise<string> {
  const helper = fresh('helper');
  const row = {
    ceilingJson: senderCeilingJson(
      { turnLevelOf: lastTurnLevelOf },
      { sessionId: worker, agentPath: WORKER }
    ),
  };
  const messageId = fresh('msg');
  noteCarriedLaunch(messageId, helper, rowsHoldOf([row]), false);
  await turn(helper, { messageId, turnStarter: 'agent-message', carriedMarks: { outsider: true } });
  return helper;
}

let runtime: FakeAgentRuntime;
let service: ReturnType<typeof wireChatMessaging>['service'];

beforeEach(() => {
  resetLiveOutsiderTurns();
  resetCarriedSources();
  resetChosenTurns();
  registerTestHomes([SENDER, WORKER, HELPER.agentPath]);
  setShouldAskActivity({ emit: async () => {} });
  const db = createTestDb();
  runtime = new FakeAgentRuntime();
  runtime.getInternalSessionId.mockReturnValue(undefined);
  runtime.getLockInfo.mockReturnValue({ clientId: 'worker-window', acquiredAt: 1 });
  runtime.isLocked.mockImplementation((_id, client) => client !== 'worker-window');
  vi.spyOn(runtimeRegistry, 'resolveForSession').mockResolvedValue(runtime);
  vi.spyOn(sessionFacts, 'describeSessionFor').mockReturnValue(async () => ({
    bound: true,
    launchOrigin: 'interactive',
    agentPath: WORKER,
    startedByExtension: null,
    roomBound: false,
  }));
  vi.spyOn(sessionFacts, 'isSessionBusy').mockResolvedValue(true);
  ({ service } = wireChatMessaging({
    db,
    store: new ChatMessageStore(db),
    meshCore: () => undefined,
    roomSessionPlace: () => undefined,
  }));
});

afterEach(() => {
  service.stop();
  setShouldAskActivity(undefined);
  setChatMessageService(undefined);
  setChatMessageStore(undefined);
  setQueuedChatCeilingResolver(undefined);
  setQueuedChatHoldResolver(undefined);
  setQueuedChatView(undefined);
  resetMessageDispatcher();
  resetChatStartedTurns();
  resetLiveOutsiderTurns();
  resetCarriedSources();
  resetChosenTurns();
  clearTestHomes();
  vi.restoreAllMocks();
});

/** A sender that read these, steering into a worker that started clean and read only C. */
async function steerFrom(source: Parameters<typeof markRunningTurnOutsider>[2]): Promise<string> {
  const sender = fresh('sender');
  await turn(sender);
  markRunningTurnOutsider(sender, SENDER, source);
  const worker = fresh('worker');
  await turn(worker);
  markRunningTurnOutsider(worker, WORKER, { kind: 'connector', connectionId: C });
  const receipt = await service.send(
    { sessionId: sender, agentPath: SENDER },
    { to: worker, message: 'one more thing for the sweep', delivery: 'steer' }
  );
  expect(receipt.status).toBe('steered');
  return worker;
}

describe('a steer carries its sender’s sources into the running chat', () => {
  it('keeps the next hop held when the steering sender read the web', async () => {
    const worker = await steerFrom({ kind: 'web', host: 'example.com' });
    const helper = await workerMessagesHelper(worker);
    expect(await writeAsks(helper)).toBe(true);
  });

  it('lets the next hop write back to C when the steering sender read only C', async () => {
    const worker = await steerFrom({ kind: 'connector', connectionId: C });
    const helper = await workerMessagesHelper(worker);
    expect(await writeAsks(helper)).toBe(false);
  });
});
