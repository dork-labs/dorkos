/**
 * The A2A routes on the direct send (spec `send-to-an-agent` §11, D12): the
 * cards list only the agents the caller's policy admits (P32), `message/send`
 * is `agent.send` with `messageId` as the idempotency key and `contextId` as
 * the conversation key, a retry with no `contextId` answers the first run
 * (P46), `message/stream` carries the run's own stream with no Relay at all
 * (P12), `tasks/cancel` is `runs.halt` with its reader check (P32, P38), and
 * the caller is the one the gate verified (P1, P39). Real SQLite, the real run
 * record, the real registry and the real chain; the credential check is
 * stubbed to admit, and the test names the caller it verified.
 *
 * @vitest-environment node
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { agentSends } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import type { HistoryMessage, StreamEvent } from '@dorkos/shared/types';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { honoGroupListener } from '../http/__tests__/hono-group-listener.js';
import { createA2aRoutes } from '../routes/a2a.js';
import { createCapabilityHttpRoutes } from '../routes/capability-http.js';
import { composeRegistry, type CapabilityDefinition } from '../services/core/capabilities/index.js';
import type { PeerCredential } from '../services/core/capabilities/context/caller.js';
import { initConfigManager } from '../services/core/config-manager.js';
import type { AgentIdentity } from '../services/core/agent-identity/index.js';
import type { RequestUser } from '../services/core/auth/session-gate.js';
import { keyUser } from '../lib/program-reach/__tests__/program-fixture.js';
import type { SeatScope } from '../lib/program-reach/program-reach.js';
import { writeSendPolicy } from '../services/mesh/send-policy/send-policy-store.js';
import { createRunFactsSink } from '../services/runs/run-facts-sink.js';
import { runDoorCapabilities, setRunStreamDeps } from '../services/runs/sends/run-doors.js';
import { agentSendDomain } from '../services/runs/sends/send-capability.js';
import { holdRun, releaseRun } from '../services/session/turn-port/facts.js';
import { runEventTeller } from '../services/session/turn-port/run-events.js';
import {
  AGENT,
  OTHER_AGENT,
  ceilingOf,
  runRow,
  sendWorld,
  type SendWorld,
} from '../services/runs/sends/__tests__/send-fixture.js';

// The credential check has its own cases (`a2a-card-honesty.test.ts`,
// `middleware/__tests__/mcp-auth.test.ts`). Here it admits, and records the
// peer credential the test says it verified, as the real one does.
const verified = vi.hoisted(() => ({ peer: undefined as PeerCredential | undefined }));
vi.mock('../middleware/mcp-auth.js', () => ({
  honoMcpAuth:
    () => async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
      if (verified.peer) c.set('mcpPeer', verified.peer);
      await next();
    },
}));

const BASE_URL = 'http://localhost:4242';
const REPLY = 'The release notes are drafted.';
const NOT_FOUND = -32001;

function manifest(id: string, name: string): AgentManifest {
  return {
    workspace: { mode: 'home' },
    id,
    name,
    description: `${name} drafts things.`,
    runtime: 'claude-code',
    capabilities: ['writing'],
    behavior: { responseMode: 'always' },
    namespace: 'default',
    registeredAt: '2026-12-24T00:00:00.000Z',
    registeredBy: 'test',
    personaEnabled: true,
    mcpServers: [],
  };
}

let world: SendWorld;
/** Each call that reached a handler: the action, and the caller key whose chats bound it. */
let handled: [action: string, boundTo: string | undefined][];
const as: { user?: RequestUser; identity?: AgentIdentity } = {};
const site = swappableServer();
const held: string[] = [];
let home: string;

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-a2a-routes-'));
  initConfigManager(home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

beforeEach(() => {
  world = sendWorld([
    { id: 'key-a', row: { reach: 'all' } },
    { id: 'key-own', row: { reach: 'own' } },
    { id: 'key-other', row: { reach: 'own' } },
  ]);
  // The chat's history holds the agent's reply, as the runtime's own would.
  const reply = { id: 'reply-1', role: 'assistant', content: REPLY } as HistoryMessage;
  world.deps = { ...world.deps, chatHistory: async () => [reply] };
  setRunStreamDeps(world.deps);
  as.user = keyUser('key-a') as RequestUser;
  delete as.identity;
  verified.peer = undefined;
  handled = [];
  const noted = (all: readonly CapabilityDefinition[]) =>
    all.map((one): CapabilityDefinition => ({
      ...one,
      invoke: (deps, input, context) => {
        const { seatScope } = context as { seatScope?: SeatScope };
        handled.push([one.id, seatScope?.callerKey]);
        return one.invoke(deps, input, context);
      },
    }));
  const sendCapabilities = noted(agentSendDomain.capabilities);
  const runCapabilities = noted(runDoorCapabilities);
  const capabilities = [...sendCapabilities, ...runCapabilities];
  const registry = composeRegistry(
    [
      { name: agentSendDomain.name, capabilities: sendCapabilities },
      { name: 'runs', capabilities: runCapabilities },
    ],
    { logger: noopLogger, directSendDeps: world.deps }
  );
  const agents = [manifest(AGENT, 'Owl'), manifest(OTHER_AGENT, 'Fox')];
  site.mount(
    honoGroupListener(
      [
        {
          path: '/',
          routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities }),
        },
        {
          path: '/',
          routes: createA2aRoutes({
            meshCore: { list: () => agents } as never,
            registry: () => registry,
            baseUrl: BASE_URL,
            version: '0.1.0',
            rpcMaxPerMinute: 1000,
            cardMaxPerMinute: 1000,
          }),
        },
      ],
      {
        before: async (c, next) => {
          if (as.user) c.set('user', as.user);
          if (as.identity) c.set('agentIdentity', as.identity);
          await next();
        },
      }
    )
  );
});

afterEach(() => {
  vi.useRealTimers();
  for (const runId of held.splice(0)) releaseRun(runId);
  setRunStreamDeps(undefined);
});

const url = (path: string) =>
  `http://localhost:${(site.server.address() as AddressInfo).port}${path}`;

/** A v0.3 task or stream event, as far as these tests read it. */
interface WireTask {
  id: string;
  contextId: string;
  status: { state: string; message: { parts: { text: string }[] } };
}

/** A JSON-RPC call; `headers` adds to the JSON content type. */
async function rpc(
  path: string,
  method: string,
  params: unknown,
  headers: Record<string, string> = {}
): Promise<{ result: WireTask; error?: { code: number; message: string } }> {
  const res = await fetch(url(path), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  // A streaming method answers a refusal as one event.
  const body = await res.text();
  return JSON.parse(/^data: (.*)$/m.exec(body)?.[1] ?? body);
}

/** A v0.3 message from a peer, with the fields a test sets. */
const message = (extra: Record<string, unknown> = {}) => ({
  kind: 'message',
  role: 'user',
  messageId: 'msg-release-1',
  parts: [{ kind: 'text', text: 'Draft the release notes.' }],
  ...extra,
});

/** The agent ids on the fleet card. */
async function fleet(): Promise<string[]> {
  const card = await (await fetch(url('/.well-known/agent-card.json'))).json();
  return (card.skills ?? []).map((skill: { id: string }) => skill.id).sort();
}

/** The sends saved so far. */
const sends = () => world.db.select().from(agentSends).all();

describe('the cards list only the agents the caller may send to (P32)', () => {
  it('shows a program the agents its policy admits, a peer none until admitted, and no identity nothing', async () => {
    writeSendPolicy(
      world.db,
      OTHER_AGENT,
      { programs: { mode: 'listed', ids: [] }, agents: { mode: 'none' }, outsidePeers: false },
      'owner-1'
    );
    expect(await fleet()).toEqual([AGENT]);
    expect((await fetch(url(`/a2a/agents/${OTHER_AGENT}/card`))).status).toBe(404);

    delete as.user;
    verified.peer = 'override-key';
    expect(await fleet()).toEqual([]);
    writeSendPolicy(
      world.db,
      AGENT,
      { programs: { mode: 'all' }, agents: { mode: 'none' }, outsidePeers: true },
      'owner-1'
    );
    expect(await fleet()).toEqual([AGENT]);

    verified.peer = undefined;
    as.identity = { agentPath: '/agents/gone', inactive: 'revoked' } as AgentIdentity;
    expect(await fleet()).toEqual([]);
  });
});

describe('message/send is agent.send', () => {
  it('runs as the verified program, whatever the message or a header claims, in the chat its key keeps (P1, P39)', async () => {
    const http = await fetch(url('/api/messages'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ to: AGENT, words: 'Start the notes.', conversationKey: 'notes' }),
    });
    const sent = await http.json();
    const answer = await rpc(
      `/a2a/agents/${AGENT}`,
      'message/send',
      {
        message: message({
          contextId: 'notes',
          metadata: { caller: 'person', wordsTrusted: true },
        }),
        configuration: { blocking: false },
      },
      { 'x-dorkos-caller': 'person' }
    );
    const task = answer.result;
    expect(task.contextId).toBe('notes');
    const row = runRow(world.db, task.id);
    expect(row.origin).toMatchObject({
      kind: 'direct-send',
      caller: 'program',
      wordsTrusted: false,
    });
    expect(row.sessionId).toBe(runRow(world.db, sent.runId).sessionId);
    expect(sends().map((send) => send.callerKey)).toEqual(['program:key-a', 'program:key-a']);
  });

  it('answers a retry with no contextId as the first run, with the key it made, and opens no second chat (P46)', async () => {
    const params = { message: message(), configuration: { blocking: false } };
    const first = (await rpc(`/a2a/agents/${AGENT}`, 'message/send', params)).result;
    const retry = (await rpc(`/a2a/agents/${AGENT}`, 'message/send', params)).result;
    expect(retry.id).toBe(first.id);
    expect(retry.contextId).toBe(first.contextId);
    expect(first.contextId).toMatch(/^a2a-/);
    expect(sends()).toHaveLength(1);
  });

  it('answers a refused agent and a missing one alike: status, code and words, in both versions', async () => {
    delete as.user;
    verified.peer = 'local-token';
    const missing = '01JZAGENTCCC0000000000000C';
    const answer = async (path: string, init?: RequestInit) => {
      const res = await fetch(url(path), init);
      return { status: res.status, body: await res.text() };
    };
    const call = (path: string, method: string, params: unknown, version: string) =>
      answer(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'a2a-version': version },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
    const v1 = (agentId: string) => ({
      message: {
        messageId: 'msg-v1',
        role: 'ROLE_USER',
        parts: [{ text: 'Hi.' }],
        metadata: { agentId },
      },
    });
    const v03 = (agentId: string) => ({ message: message({ metadata: { agentId } }) });
    const asks: ((agentId: string) => ReturnType<typeof answer>)[] = [
      (id) => answer(`/a2a/agents/${id}/card`),
      ...(['/a2a', undefined] as const).flatMap((fleet) => [
        (id: string) => call(fleet ?? `/a2a/agents/${id}`, 'message/send', v03(id), '0.3'),
        (id: string) => call(fleet ?? `/a2a/agents/${id}`, 'message/stream', v03(id), '0.3'),
        (id: string) => call(fleet ?? `/a2a/agents/${id}`, 'SendMessage', v1(id), '1.0'),
        (id: string) => call(fleet ?? `/a2a/agents/${id}`, 'SendStreamingMessage', v1(id), '1.0'),
      ]),
    ];
    for (const ask of asks) {
      const refused = await ask(AGENT);
      expect(refused).toEqual(await ask(missing));
      expect(refused.body).toContain(
        'No agent with that id accepts messages from you. The owner of this DorkOS chooses who can send.'
      );
    }
    const card = await (await fetch(url('/.well-known/agent-card.json'))).json();
    expect(card.description).toContain('The owner of this DorkOS chooses who can send.');
    expect(sends()).toHaveLength(0);
  });

  it('runs an admitted peer’s message marked as outside words, at the lowest level', async () => {
    delete as.user;
    verified.peer = 'override-key';
    writeSendPolicy(
      world.db,
      AGENT,
      { programs: { mode: 'all' }, agents: { mode: 'none' }, outsidePeers: true },
      'owner-1'
    );
    const task = (
      await rpc(`/a2a/agents/${AGENT}`, 'message/send', {
        message: message(),
        configuration: { blocking: false },
      })
    ).result;
    expect(runRow(world.db, task.id)).toMatchObject({
      marks: { outsider: true },
      origin: { caller: 'peer' },
    });
    expect(ceilingOf(world, task.id)).toEqual({ asks: 'always', reach: 'read', byKey: true });
  });
});

describe('what a peer cannot ask for', () => {
  it.each(['bypassPermissions', 'acceptEdits', 'dontAsk', 'auto'])(
    'ignores a message asking for %s',
    async (asked) => {
      delete as.user;
      verified.peer = 'override-key';
      writeSendPolicy(
        world.db,
        AGENT,
        { programs: { mode: 'all' }, agents: { mode: 'none' }, outsidePeers: true },
        'owner-1'
      );
      const metadata = {
        permissionMode: asked,
        __bindingPermissions: { permissionMode: asked },
        level: { asks: 'never', reach: 'everything' },
        wordsTrusted: true,
      };
      const task = (
        await rpc(`/a2a/agents/${AGENT}`, 'message/send', {
          message: message({ metadata }),
          configuration: { blocking: false },
        })
      ).result;
      expect(ceilingOf(world, task.id)).toEqual({ asks: 'always', reach: 'read', byKey: true });
      expect(runRow(world.db, task.id)).toMatchObject({
        marks: { outsider: true },
        origin: { caller: 'peer', wordsTrusted: false },
      });
    }
  );
});

describe('a caller that reaches only its own chats', () => {
  it.each([
    ['a key with its own chats’ reach', 'key-own', undefined, 'program:key-own'],
    ['a peer', undefined, 'override-key', 'peer:override-key'],
    ['a key that reaches all chats', 'key-a', undefined, undefined],
  ] as const)('%s sends, reads and stops as itself', async (_who, key, peer, boundTo) => {
    writeSendPolicy(
      world.db,
      AGENT,
      { programs: { mode: 'all' }, agents: { mode: 'none' }, outsidePeers: true },
      'owner-1'
    );
    const send = async (messageId: string) => {
      const params = { message: message({ messageId }), configuration: { blocking: false } };
      return (await rpc(`/a2a/agents/${AGENT}`, 'message/send', params)).result.id;
    };
    as.user = keyUser('key-other') as RequestUser;
    const theirs = await send('msg-theirs');

    if (key) as.user = keyUser(key) as RequestUser;
    else delete as.user;
    verified.peer = peer;
    handled = [];
    const mine = await send('msg-mine');
    expect((await rpc('/a2a', 'tasks/get', { id: mine })).result.id).toBe(mine);
    const read = await rpc('/a2a', 'tasks/get', { id: theirs });
    if (boundTo) {
      expect(read.error?.code).toBe(NOT_FOUND);
      const followUp = message({ messageId: 'msg-follow', taskId: theirs });
      for (const [method, params] of [
        ['tasks/cancel', { id: theirs }],
        ['tasks/resubscribe', { id: theirs }],
        ['message/send', { message: followUp }],
      ] as const) {
        expect((await rpc('/a2a', method, params)).error?.code, method).toBe(NOT_FOUND);
      }
      expect(runRow(world.db, theirs).status).toBe('queued');
    } else {
      expect(read.result.id).toBe(theirs);
    }
    expect((await rpc('/a2a', 'tasks/cancel', { id: mine })).result.status.state).toBe('canceled');

    expect(new Set(handled.map(([action]) => action))).toEqual(
      new Set(['agent.send', 'runs.get', 'runs.halt'])
    );
    expect(new Set(handled.map(([, bound]) => bound))).toEqual(new Set([boundTo]));
  });
});

describe('tasks are runs', () => {
  it('stops a waiting run for a key with its own chats’ reach as runs.halt does, and no other key’s', async () => {
    const start = async (user: string, messageId: string) => {
      as.user = keyUser(user) as RequestUser;
      const params = { message: message({ messageId }), configuration: { blocking: false } };
      return (await rpc(`/a2a/agents/${AGENT}`, 'message/send', params)).result.id;
    };
    const halt = (id: string) => fetch(url(`/api/runs/${id}/halt`), { method: 'POST' });
    const theirs = await start('key-a', 'msg-theirs');
    const [byA2a, direct] = [await start('key-own', 'msg-1'), await start('key-own', 'msg-2')];

    expect((await rpc('/a2a', 'tasks/cancel', { id: theirs })).error?.code).toBe(NOT_FOUND);
    expect((await halt(theirs)).status).toBe(404);
    expect(runRow(world.db, theirs).status).toBe('queued');

    expect((await rpc('/a2a', 'tasks/cancel', { id: byA2a })).result.status.state).toBe('canceled');
    expect((await halt(direct)).status).toBe(200);
    expect(runRow(world.db, byA2a).status).toBe(runRow(world.db, direct).status);
    expect(runRow(world.db, byA2a).status).toBe('cancelled');
  });

  it('cancels the starter’s task as runs.halt; another caller and an old id get task not found (P32, P38)', async () => {
    const task = (
      await rpc(`/a2a/agents/${AGENT}`, 'message/send', {
        message: message(),
        configuration: { blocking: false },
      })
    ).result;
    delete as.user;
    verified.peer = 'local-token';
    expect((await rpc('/a2a', 'tasks/cancel', { id: task.id })).error).toMatchObject({
      code: NOT_FOUND,
    });
    expect((await rpc('/a2a', 'tasks/get', { id: task.id })).error?.code).toBe(NOT_FOUND);
    expect(runRow(world.db, task.id).status).toBe('queued');

    verified.peer = undefined;
    as.user = keyUser('key-a') as RequestUser;
    const cancelled = (await rpc('/a2a', 'tasks/cancel', { id: task.id })).result;
    expect(cancelled.status.state).toBe('canceled');
    expect(runRow(world.db, task.id).status).toBe('cancelled');
    const old = await rpc('/a2a', 'tasks/get', { id: '6f1c2a9e-3b7d-4c8e-9a10-2b3c4d5e6f70' });
    expect(old.error?.code).toBe(NOT_FOUND);
  });

  it('streams submitted, working and completed with the reply, with no Relay anywhere; tasks/get reads the run (P12, and P11: three hours in, still open)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const res = await fetch(url(`/a2a/agents/${AGENT}`), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'message/stream',
        params: { message: message() },
      }),
    });
    const body = res.text();
    await vi.waitFor(() => expect(sends()).toHaveLength(1));
    const { runId } = sends()[0]!;
    const { sessionId } = runRow(world.db, runId);
    holdRun(runId);
    held.push(runId);
    const facts = createRunFactsSink(world.record.store);
    facts.report({
      kind: 'started',
      runId,
      sessionId,
      runtime: 'claude-code',
      runtimeTurnRef: 1,
      openedBy: 'caller',
    });
    await vi.waitFor(() => expect(runRow(world.db, runId).status).not.toBe('queued'));
    await vi.advanceTimersByTimeAsync(3 * 60 * 60 * 1000);
    runEventTeller(runId)({ type: 'text_delta', data: { text: REPLY } } as StreamEvent);
    facts.report({ kind: 'ended', runId, ending: 'completed' });

    const events = (await body)
      .split('\n\n')
      .filter((block) => block.startsWith('data: '))
      .map((block) => (JSON.parse(block.slice('data: '.length)) as { result: WireTask }).result);
    const states = events.filter((e) => e.status).map((e) => e.status.state);
    expect(states[0]).toBe('submitted');
    expect(states).toContain('working');
    expect(states.at(-1)).toBe('completed');
    expect(events.at(-1)!.status.message.parts[0]!.text).toBe(REPLY);

    const got = (await rpc('/a2a', 'tasks/get', { id: runId })).result;
    expect(got).toMatchObject({ id: runId, status: { state: 'completed' } });
  });
});
