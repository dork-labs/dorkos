/**
 * An agent reading a run's stream over HTTP (spec `send-to-an-agent` §9.2): it
 * gets the run's status, holds and end, and the reply once, fenced, in
 * `run.ended`; never `run.text`, live, replayed or in a snapshot. Its turn is
 * marked by what the run's chat held when the run ended. The caller is what the
 * route really builds: a verified identity that names its chat, no `sessionId`.
 * Real SQLite, run record, chain and turn marks.
 *
 * @vitest-environment node
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ulid } from 'ulidx';
import { sessionMetadata, type Db } from '@dorkos/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { createTestDb } from '@dorkos/test-utils/db';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { env } from '../../env.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { eventFanOut } from '../../services/core/event-fan-out.js';
import {
  initAgentIdentityService,
  resetAgentIdentityService,
  type AgentIdentity,
} from '../../services/core/agent-identity/index.js';
import { setAgentHomeRegistry } from '../../services/core/agent-identity/agent-home.js';
import {
  callerChatOf,
  type ChatTurnPorts,
} from '../../services/core/capabilities/context/caller-chat.js';
import { markCallerTurnWithSources } from '../../services/core/capabilities/mark-caller-turn.js';
import {
  chatHoldsOutsideText,
  chatReadSources,
} from '../../services/core/turn-power/chat-outside-words.js';
import { setContinuationHoldDb } from '../../services/core/turn-power/continuation-hold.js';
import { resetChosenTurns } from '../../services/core/turn-power/full-autonomy.js';
import { resetLiveOutsiderTurns } from '../../services/core/turn-power/live-outsider-turns.js';
import {
  markRunningTurnOutsider,
  marksOf,
  recordTurnLevels,
} from '../../services/core/turn-power/turn-levels.js';
import { marksHold } from '../../services/core/turn-power/turn-marks.js';
import { renderChatMessage } from '../../services/conversations/chat-messages/chat-message-fence.js';
import { setAgentPathLookup } from '../../services/mesh/agent-path-lookup.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../services/runtimes/claude-code/runtime-constants.js';
import { setRunStreamDeps } from '../../services/runs/sends/run-doors.js';
import type { DirectSendDeps } from '../../services/runs/sends/send-deps.js';
import { sendWorld, type SendWorld } from '../../services/runs/sends/__tests__/send-fixture.js';
import {
  endRun,
  openRunStream,
  releaseRunningRuns,
  runningRun,
  tell,
  runStreamAreas,
  runStreamGroup,
} from './run-stream.fixture.js';

const AGENT_PATH = '/agents/wren';
const READER_ID = '01JZ0000000000000000000ANA';
const READER_PATH = '/agents/ana';
const REPLY = 'Three things shipped.';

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

async function open(runId: string, lastEventId?: string) {
  const stream = await openRunStream(site.server, runId, lastEventId);
  if (stream.res.status !== 200) throw new Error(await stream.res.text());
  return stream;
}
const write = (runId: string, text: string) => tell(runId, { type: 'text_delta', data: { text } });
const hold = (runId: string) => tell(runId, { type: 'approval_required', data: {} });
const readOutside = () =>
  markRunningTurnOutsider(runChat, AGENT_PATH, { kind: 'web', tool: 'WebFetch' });
const readerMarked = () => marksHold(marksOf(reader, READER_PATH));

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-run-stream-agent-'));
  initConfigManager(home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

beforeEach(async () => {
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
    replySoFar: () => 'Written before anyone read. ',
    chatHistory: async () => [
      { id: 'u1', role: 'user', content: 'Summarise the week.' },
      { id: 'a1', role: 'assistant', content: REPLY },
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
  const agentIdentity: AgentIdentity = {
    agentPath: READER_PATH,
    displayName: 'Ana',
    createdAt: '2026-12-01T12:00:00.000Z',
    chatId: reader,
  };
  site.mount(
    honoGroupListener(runStreamGroup(deps), {
      before: async (c, next) => {
        c.set('agentIdentity', agentIdentity);
        await next();
      },
    })
  );
});

afterEach(() => {
  releaseRunningRuns();
  setRunStreamDeps(undefined);
  setAgentPathLookup(undefined);
  setAgentHomeRegistry(undefined);
  vi.restoreAllMocks();
});

describe('an agent reading a run’s stream (§9.2)', () => {
  it('gets no run.text live, and reads the reply fenced at the end, its turn marked', async () => {
    const runId = runningRun(world, `agent:${READER_ID}`, runChat);
    const stream = await open(runId);
    await stream.until(1);
    expect(readerMarked()).toBe(false);
    readOutside();
    write(runId, 'Three things ');
    hold(runId);
    write(runId, 'shipped.');
    endRun(world, runId);
    await stream.ended();
    expect(stream.frames.map((f) => f.event)).toEqual([
      'run.status',
      'run.held',
      'run.status',
      'run.ended',
    ]);
    const { reply } = stream.frames.at(-1)!.data.payload as { reply: { text: string } };
    expect(reply.text).toContain(REPLY);
    expect(reply.text).toContain('A message from a teammate agent');
    expect(readerMarked()).toBe(true);
  });

  it('gets no run.text on a reconnect inside the window or past it', async () => {
    const runId = runningRun(world, `agent:${READER_ID}`, runChat);
    const first = await open(runId);
    await first.until(1);
    hold(runId);
    await first.until(2);
    await first.cancel();
    readOutside();
    write(runId, 'Three things shipped.');
    hold(runId);
    const cursor = first.frames[1]!.id!;
    const inside = await open(runId, cursor);
    const past = await open(runId, cursor.replace(/-[^-]+-(\d+)$/, '-oldgeneration-$1'));
    await Promise.all([inside.until(1), past.until(1)]);
    endRun(world, runId);
    await Promise.all([inside.ended(), past.ended()]);
    expect(inside.frames.map((f) => f.event)).toEqual(['run.held', 'run.status', 'run.ended']);
    expect(past.frames.map((f) => f.event)).toEqual(['run.status', 'run.status', 'run.ended']);
    for (const { frames } of [inside, past]) {
      expect(JSON.stringify(frames.at(-1)!.data.payload)).toContain('A message from a teammate');
    }
    expect(readerMarked()).toBe(true);
  });

  it('gets nothing where the owner blocked messages for agents, as runs.get answers it', async () => {
    const runId = runningRun(world, `agent:${READER_ID}`, runChat);
    runStreamAreas({ messages: 'blocked' });
    const { res } = await openRunStream(site.server, runId);
    expect([res.status, (await res.json()).code]).toEqual([403, 'forbidden']);
  });

  it('is left unmarked by a run that only held the team’s words', async () => {
    const runId = runningRun(world, `agent:${READER_ID}`, runChat);
    const stream = await open(runId);
    await stream.until(1);
    write(runId, REPLY);
    endRun(world, runId);
    await stream.ended();
    expect(JSON.stringify(stream.frames.at(-1)!.data.payload)).toContain(REPLY);
    expect(readerMarked()).toBe(false);
  });
});

describe('on an agent computer', () => {
  const role = env.DORKOS_SERVER_ROLE;
  afterEach(() => {
    env.DORKOS_SERVER_ROLE = role;
    resetAgentIdentityService();
  });

  it('is a read, as runs.get is: open to an agent for its own run, and to nobody without a token', async () => {
    env.DORKOS_SERVER_ROLE = 'agent-computer';
    const token = await initAgentIdentityService(holds).mint({
      agentPath: READER_PATH,
      displayName: 'Ana',
    });
    const asAgent = { 'X-DorkOS-Agent': token };
    const own = runningRun(world, `agent:${READER_ID}`, runChat);
    const stream = await openRunStream(site.server, own, undefined, asAgent);
    expect(stream.res.status).toBe(200);
    await stream.cancel();
    const another = runningRun(world, 'agent:01JZ000000000000000000BOB0');
    expect((await openRunStream(site.server, another, undefined, asAgent)).res.status).toBe(404);
    expect((await openRunStream(site.server, own)).res.status).toBe(401);
  });
});
