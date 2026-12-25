/**
 * An agent reading a run over A2A (spec `send-to-an-agent` §9.1, §9.2, §11.1,
 * DOR-5324): by `tasks/get` and by the run's stream it gets the finished reply,
 * fenced as another agent's words, never the words as they are written, and the
 * read marks the chat its token names, as `chat.read` does. The caller is what
 * the A2A routes really build: a verified identity that names its chat, and no
 * session id. Real SQLite, run record, registry, chain and turn marks.
 *
 * @vitest-environment node
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { ulid } from 'ulidx';
import { sessionMetadata, type Db } from '@dorkos/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { noopLogger } from '@dorkos/shared/logger';
import type { HistoryMessage, StreamEvent } from '@dorkos/shared/types';
import { createTestDb } from '@dorkos/test-utils/db';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { env } from '../env.js';
import { honoGroupListener } from '../http/__tests__/hono-group-listener.js';
import { createA2aRoutes } from '../routes/a2a.js';
import {
  endRun,
  releaseRunningRuns,
  runningRun,
  tell,
} from '../routes/__tests__/run-stream.fixture.js';
import { initConfigManager } from '../services/core/config-manager.js';
import { eventFanOut } from '../services/core/event-fan-out.js';
import type { AgentIdentity } from '../services/core/agent-identity/index.js';
import { setAgentHomeRegistry } from '../services/core/agent-identity/agent-home.js';
import { composeRegistry } from '../services/core/capabilities/index.js';
import {
  callerChatOf,
  type ChatTurnPorts,
} from '../services/core/capabilities/context/caller-chat.js';
import { markCallerTurnWithSources } from '../services/core/capabilities/mark-caller-turn.js';
import {
  chatHoldsOutsideText,
  chatReadSources,
} from '../services/core/turn-power/chat-outside-words.js';
import { setContinuationHoldDb } from '../services/core/turn-power/continuation-hold.js';
import { resetChosenTurns } from '../services/core/turn-power/full-autonomy.js';
import { resetLiveOutsiderTurns } from '../services/core/turn-power/live-outsider-turns.js';
import {
  markRunningTurnOutsider,
  marksOf,
  recordTurnLevels,
} from '../services/core/turn-power/turn-levels.js';
import { marksHold } from '../services/core/turn-power/turn-marks.js';
import { renderChatMessage } from '../services/conversations/chat-messages/chat-message-fence.js';
import { setAgentPathLookup } from '../services/mesh/agent-path-lookup.js';
import { CLAUDE_CODE_CAPABILITIES } from '../services/runtimes/claude-code/runtime-constants.js';
import { runDoorCapabilities, setRunStreamDeps } from '../services/runs/sends/run-doors.js';
import { runStreamHub } from '../services/runs/sends/run-stream.js';
import type { DirectSendDeps } from '../services/runs/sends/send-deps.js';
import { sendWorld, type SendWorld } from '../services/runs/sends/__tests__/send-fixture.js';

/** The shared key the agent's program signs in with; its agent token still names it. */
const SHARED_KEY = 'a2a-agent-reader-key';
const envOf = env as { MCP_API_KEY: string | undefined };
const keyBefore = envOf.MCP_API_KEY;

const RUN_AGENT_PATH = '/agents/wren';
const READER_ID = '01JZ0000000000000000000ANA';
const READER_PATH = '/agents/ana';
const REPLY = 'Three things shipped.';
const FENCE = 'A message from a teammate agent';

const site = swappableServer();
let home: string;
let world: SendWorld;
let holds: Db;
let runChat: string;
let reader: string;

/** What says which chat a token's call comes from, as boot wires it: the reader is mid-turn. */
const chatTurn: ChatTurnPorts = {
  agentIdForPath: (path) => (path === READER_PATH ? READER_ID : undefined),
  resolveChat: (id) => id,
  liveRun: () => ({ agentId: READER_ID }),
  projectorBusy: () => false,
  chatAgentPath: async () => READER_PATH,
};

/** A chat born in this process, running one turn at Full autonomy. */
async function liveChat(name: string): Promise<string> {
  const sessionId = `${name}-${ulid()}`;
  holds.insert(sessionMetadata).values({ sessionId, createdAt: new Date().toISOString() }).run();
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'bypassPermissions'
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi')) {
    // drain
  }
  return sessionId;
}

/** One v0.3 call as the reading agent: its whole answer, a stream read to its end. */
async function call(method: string, id: string): Promise<string> {
  const { port } = site.server.address() as AddressInfo;
  const res = await fetch(`http://localhost:${port}/a2a`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${SHARED_KEY}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { id } }),
  });
  return res.text();
}

const readOutside = () =>
  markRunningTurnOutsider(runChat, RUN_AGENT_PATH, { kind: 'web', tool: 'WebFetch' });
const readerMarked = () => marksHold(marksOf(reader, READER_PATH));

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-a2a-agent-reader-'));
  initConfigManager(home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

beforeEach(async () => {
  envOf.MCP_API_KEY = SHARED_KEY;
  resetChosenTurns();
  resetLiveOutsiderTurns();
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  holds = createTestDb();
  setContinuationHoldDb(holds);
  setAgentPathLookup({
    getByPath: (path: string) => (path === READER_PATH ? { id: READER_ID } : undefined),
  } as never);
  setAgentHomeRegistry({
    isRegisteredHome: (dir) => dir === READER_PATH,
    listRegisteredHomes: () => [READER_PATH],
    managedWorkspaceOwner: () => null,
    roomsDir: null,
  });
  runChat = await liveChat('run');
  reader = await liveChat('reader');
  world = sendWorld();
  const deps: DirectSendDeps = {
    ...world.deps,
    chatHistory: async () => [
      { id: 'u1', role: 'user', content: 'Summarise the week.' } as HistoryMessage,
      { id: 'a1', role: 'assistant', content: REPLY } as HistoryMessage,
    ],
    // As boot wires them (`startup/steps/agent-persona-deps.ts`).
    fenceReply: (from, text) =>
      renderChatMessage({ agentName: 'Wren', chatTitle: null, ...from }, 'report', text).text,
    holdsOutsideWords: chatHoldsOutsideText,
    callingChat: async (context) => {
      const chat = await callerChatOf(chatTurn, context);
      return chat.ok ? chat : undefined;
    },
    markChatRead: (chat, chatId) =>
      markCallerTurnWithSources(
        { sessionId: chat.chatId, identity: { agentPath: chat.agentPath } },
        chatReadSources(chatId),
        'runs.get'
      ),
  };
  setRunStreamDeps(deps);
  const registry = composeRegistry([{ name: 'runs', capabilities: runDoorCapabilities }], {
    logger: noopLogger,
    directSendDeps: deps,
  });
  const agentIdentity: AgentIdentity = {
    agentPath: READER_PATH,
    displayName: 'Ana',
    createdAt: '2026-12-01T12:00:00.000Z',
    chatId: reader,
  };
  site.mount(
    honoGroupListener(
      {
        path: '/',
        routes: createA2aRoutes({
          meshCore: { list: () => [] } as never,
          registry: () => registry,
          baseUrl: 'http://localhost:4242',
          version: '0.1.0',
        }),
      },
      {
        before: async (c, next) => {
          c.set('agentIdentity', agentIdentity);
          await next();
        },
      }
    )
  );
});

afterEach(() => {
  envOf.MCP_API_KEY = keyBefore;
  releaseRunningRuns();
  setRunStreamDeps(undefined);
  setAgentPathLookup(undefined);
  setAgentHomeRegistry(undefined);
  vi.restoreAllMocks();
});

describe('an agent reading a run over A2A', () => {
  it('gets the reply fenced by tasks/get, and its chat is marked', async () => {
    const runId = runningRun(world, `agent:${READER_ID}`, runChat);
    readOutside();
    endRun(world, runId);
    expect(readerMarked()).toBe(false);
    const answer = await call('tasks/get', runId);
    expect(answer).toContain(FENCE);
    expect(answer).toContain(REPLY);
    expect(readerMarked()).toBe(true);
  });

  it('gets the reply once, fenced, at the end of the stream, and its chat is marked', async () => {
    const runId = runningRun(world, `agent:${READER_ID}`, runChat);
    const opened = vi.spyOn(runStreamHub()!, 'open');
    const answer = call('tasks/resubscribe', runId);
    await vi.waitFor(() => expect(opened).toHaveBeenCalled());
    readOutside();
    tell(runId, { type: 'text_delta', data: { text: 'Words as they are written.' } });
    endRun(world, runId);
    const text = await answer;
    expect(text).not.toContain('Words as they are written.');
    expect(text).not.toContain('artifact-update');
    expect(text.split(REPLY)).toHaveLength(2);
    expect(text).toContain(FENCE);
    expect(text).toContain('"completed"');
    expect(readerMarked()).toBe(true);
  });

  it('is left unmarked by a run that only held the team’s words', async () => {
    const runId = runningRun(world, `agent:${READER_ID}`, runChat);
    endRun(world, runId);
    expect(await call('tasks/get', runId)).toContain(REPLY);
    expect(readerMarked()).toBe(false);
  });
});
