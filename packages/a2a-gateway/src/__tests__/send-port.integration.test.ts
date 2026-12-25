/**
 * Integration: the gateway over a real HTTP server, answering every A2A
 * method through the port onto the direct send (spec `send-to-an-agent`
 * §11.1). The port is this package's edge, so it is a scripted fake here; the
 * server's real port is proved in `apps/server/src/__tests__/a2a-routes.test.ts`.
 *
 * Covers both dialects: the v0.3 method names by hand, and the v1.0 wire
 * through the SDK's own client.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClientFactory, JsonRpcTransportFactory } from '@a2a-js/sdk/client';
import { Role, TaskState, type Task } from '@a2a-js/sdk';
import type {
  AgentSendAnswer,
  AgentSendInput,
  RunStreamEvent,
} from '@dorkos/shared/agent-send-schemas';
import { noopLogger } from '@dorkos/shared/logger';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import type { RunStatus } from '@dorkos/shared/run-schemas';
import { createA2aGateway } from '../http-handlers.js';
import { textPart } from '../a2a-model.js';
import { A2aRefusal, type A2aRun, type A2aSendPort } from '../types.js';
import { serveGateway, type ServedGateway } from './serve-gateway.js';

const OWL = '01JZAGENTAAA0000000000000A';
const FOX = '01JZAGENTBBB0000000000000B';

function manifest(id: string, name: string): AgentManifest {
  return {
    id,
    name,
    description: `${name} helps.`,
    runtime: 'claude-code',
    capabilities: ['code-review'],
  } as unknown as AgentManifest;
}

/** A scripted direct send: runs keyed by idempotency key, as `agent.send` keeps them. */
class FakePort implements A2aSendPort {
  admitted: AgentManifest[] = [manifest(OWL, 'Owl')];
  readonly sends: AgentSendInput[] = [];
  readonly halts: string[] = [];
  readonly runs = new Map<string, A2aRun>();
  private readonly byKey = new Map<string, string>();
  private seq = 0;
  /** What a new run looks like once read: queued, or already ended with this reply. */
  reply: string | null = 'All tests pass.';
  frames: RunStreamEvent[] = [];

  agents = () => this.admitted;

  async send(input: AgentSendInput): Promise<AgentSendAnswer> {
    this.sends.push(input);
    if (!this.admitted.some((agent) => agent.id === input.to)) {
      throw new A2aRefusal('not_found', 'No agent you can send to has that name.');
    }
    const known = input.idempotencyKey ? this.byKey.get(input.idempotencyKey) : undefined;
    const runId = known ?? `01JZRUN${String(++this.seq).padStart(19, '0')}`;
    if (!known) {
      if (input.idempotencyKey) this.byKey.set(input.idempotencyKey, runId);
      const ended = this.reply !== null;
      this.runs.set(runId, {
        run: `dork:turn:${runId}`,
        runId,
        chat: 'dork:chat:chat-1',
        agent: `dork:agent:${input.to}`,
        status: ended ? 'ended' : 'queued',
        ...(ended
          ? { ending: 'completed', reply: { text: this.reply, at: 'now', moreInChat: false } }
          : { waiting: 'chat_busy' }),
        conversationKey: input.conversationKey ?? null,
      } as A2aRun);
    }
    return { runId, repeat: known !== undefined } as AgentSendAnswer;
  }

  async read(runId: string): Promise<A2aRun> {
    const run = this.runs.get(runId);
    if (!run) throw new A2aRefusal('not_found', 'No run you can read has that id.');
    return run;
  }

  async halt(runId: string) {
    this.halts.push(runId);
    const run = await this.read(runId);
    this.runs.set(runId, { ...run, status: 'cancelled' as RunStatus });
    return { run: run.run, status: 'cancelled' as RunStatus, stopped: true };
  }

  /** Set to keep a stream open after its frames, as a quiet run does. */
  quiet = false;
  /** Whether the last quiet stream was let go. */
  left = false;

  async *stream(_runId: string, signal: AbortSignal): AsyncIterable<RunStreamEvent> {
    for (const frame of this.frames) yield frame;
    if (!this.quiet) return;
    await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
    this.left = true;
  }
}

const frame = <T extends RunStreamEvent['type']>(
  type: T,
  payload: Extract<RunStreamEvent, { type: T }>['payload']
) => ({ seq: 1, at: 'now', type, payload }) as RunStreamEvent;

let served: ServedGateway;
let port: FakePort;
/** What the gateway logged as an error. */
let logged: unknown[];

beforeEach(async () => {
  served = await serveGateway();
  port = new FakePort();
  logged = [];
  const logger = { ...noopLogger, error: (...args: unknown[]) => void logged.push(...args) };
  const config = { baseUrl: served.baseUrl, version: '1.0.0' };
  served.mount(createA2aGateway({ config, logger }), port);
});
afterEach(() => served.close());

/** A v0.3 task or stream event on the wire, as far as these tests read it. */
interface WireTask {
  id: string;
  kind?: string;
  contextId: string;
  status: { state: string; message: { parts: { text: string }[] } };
  artifact?: { parts: { text: string }[] };
}

/** A JSON-RPC answer. */
interface WireAnswer {
  result: WireTask;
  error: { code: number; message: string };
}

async function rpc(path: string, method: string, params: unknown): Promise<WireAnswer> {
  const res = await fetch(`${served.baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return res.json();
}

/** A v0.3 user message. */
const message = (extra: Record<string, unknown> = {}) => ({
  kind: 'message',
  role: 'user',
  messageId: 'msg-1',
  parts: [{ kind: 'text', text: 'Run the tests.' }],
  ...extra,
});

describe('the cards', () => {
  it('list only the agents the port admits, and 404 any other', async () => {
    port.admitted = [manifest(OWL, 'Owl')];
    const fleet = await (await fetch(`${served.baseUrl}/.well-known/agent-card.json`)).json();
    expect(fleet.skills.map((skill: { id: string }) => skill.id)).toEqual([OWL]);
    const own = await fetch(`${served.baseUrl}/a2a/agents/${OWL}/card`);
    const other = await fetch(`${served.baseUrl}/a2a/agents/${FOX}/card`);
    const missing = await fetch(`${served.baseUrl}/a2a/agents/01JZAGENTCCC0000000000000C/card`);
    expect(own.status).toBe(200);
    expect(other.status).toBe(404);
    expect(await other.json()).toEqual(await missing.json());
  });
});

describe('message/send as agent.send', () => {
  it('sends messageId as the idempotency key, waits when blocking, and answers the run as the task', async () => {
    const answer = await rpc(`/a2a/agents/${OWL}`, 'message/send', { message: message() });
    const task = answer.result;
    expect(port.sends[0]).toMatchObject({
      to: OWL,
      words: 'Run the tests.',
      idempotencyKey: 'msg-1',
      waitSeconds: 60,
    });
    expect(task.id).toBe([...port.runs.keys()][0]);
    expect(task.status.state).toBe('completed');
    expect(task.status.message.parts[0]!.text).toBe('All tests pass.');
    expect(task.contextId).toBe(port.sends[0]!.conversationKey);
  });

  it('makes the same key for a retry with no contextId, so the retry answers the first run (P46)', async () => {
    const first = (await rpc(`/a2a/agents/${OWL}`, 'message/send', { message: message() })).result;
    const retry = (await rpc(`/a2a/agents/${OWL}`, 'message/send', { message: message() })).result;
    expect(port.sends[0]!.conversationKey).toMatch(/^a2a-[0-9a-f]{40}$/);
    expect(port.sends[1]!.conversationKey).toBe(port.sends[0]!.conversationKey);
    expect(retry.id).toBe(first.id);
    expect(retry.contextId).toBe(first.contextId);
    expect(port.runs.size).toBe(1);
  });

  it('keeps a contextId as the conversation key, and answers at once when not blocking', async () => {
    port.reply = null;
    const task = (
      await rpc(`/a2a/agents/${OWL}`, 'message/send', {
        message: message({ contextId: 'release-notes' }),
        configuration: { blocking: false },
      })
    ).result;
    expect(port.sends[0]).toMatchObject({ conversationKey: 'release-notes' });
    expect(port.sends[0]!.waitSeconds).toBeUndefined();
    expect(task).toMatchObject({ contextId: 'release-notes', status: { state: 'submitted' } });
    expect(task.status.message.parts[0]!.text).toBe('Waiting for the agent’s chat to be free.');
  });

  it('sends a taskId as a follow-up in that task’s conversation, as a new task', async () => {
    const first = (
      await rpc(`/a2a/agents/${OWL}`, 'message/send', {
        message: message({ contextId: 'release-notes' }),
      })
    ).result;
    const next = (
      await rpc('/a2a', 'message/send', {
        message: message({ messageId: 'msg-2', taskId: first.id }),
      })
    ).result;
    expect(port.sends[1]).toMatchObject({ to: OWL, conversationKey: 'release-notes' });
    expect(next.id).not.toBe(first.id);
  });

  it('refuses a messageId outside the key’s characters as invalid params', async () => {
    const answer = await rpc(`/a2a/agents/${OWL}`, 'message/send', {
      message: message({ messageId: 'has spaces' }),
    });
    expect(answer.error.code).toBe(-32602);
    expect(port.sends).toHaveLength(0);
  });

  it('answers an untargeted fleet message with how to name an agent, sending nothing', async () => {
    const answer = await rpc('/a2a', 'message/send', { message: message() });
    expect(answer.error.message).toContain('/a2a/agents/{agentId}');
    expect(port.sends).toHaveLength(0);
  });
});

describe('tasks as runs', () => {
  it('reads a task as runs.get, cancels it as runs.halt, and answers an unknown id as task not found', async () => {
    port.reply = null;
    const task = (await rpc(`/a2a/agents/${OWL}`, 'message/send', { message: message() })).result;
    const got = (await rpc('/a2a', 'tasks/get', { id: task.id })).result;
    expect(got).toMatchObject({ id: task.id, status: { state: 'submitted' } });
    const cancelled = (await rpc('/a2a', 'tasks/cancel', { id: task.id })).result;
    expect(port.halts).toEqual([task.id]);
    expect(cancelled.status.state).toBe('canceled');
    const unknown = await rpc('/a2a', 'tasks/get', { id: '01JZRUNOLD0000000000000000' });
    expect(unknown.error.code).toBe(-32001);
  });

  it('streams the run as submitted, working, the reply’s words and completed (P12, the gateway half)', async () => {
    port.reply = null;
    port.frames = [
      frame('run.status', { status: 'running' }),
      frame('run.text', { delta: 'All tests ' }),
      frame('run.text', { delta: 'pass.' }),
      frame('run.status', { status: 'ended' }),
      frame('run.ended', {
        ending: 'completed',
        reply: { text: 'All tests pass.', at: 'now', moreInChat: false, outsideWords: false },
      }),
    ];
    const res = await fetch(`${served.baseUrl}/a2a/agents/${OWL}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'message/stream',
        params: { message: message() },
      }),
    });
    const events = (await res.text())
      .split('\n\n')
      .filter((block) => block.startsWith('data: '))
      .map((block) => (JSON.parse(block.slice('data: '.length)) as WireAnswer).result);
    const states = events.filter((e) => e.status).map((e) => e.status.state);
    expect(states).toEqual(['submitted', 'working', 'completed']);
    expect(events.at(-1)!.status.message.parts[0]!.text).toBe('All tests pass.');
    const words = events.filter((e) => e.kind === 'artifact-update');
    expect(words.map((e) => e.artifact!.parts[0]!.text).join('')).toBe('All tests pass.');
  });
});

describe('a reply the stream could not read', () => {
  it('says so, and never that the agent wrote none', async () => {
    port.reply = null;
    port.frames = [frame('run.ended', { ending: 'completed' })];
    const res = await fetch(`${served.baseUrl}/a2a/agents/${OWL}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'message/stream',
        params: { message: message() },
      }),
    });
    const text = await res.text();
    expect(text).toContain('its reply could not be read');
    expect(text).not.toContain('finished without a reply');
  });
});

describe('an unexpected error', () => {
  const DETAIL = "ENOENT: no such file, open '/srv/example/notes.jsonl'";

  it('reaches the caller as one fixed sentence on every method, and the log in full', async () => {
    port.reply = null;
    const { id } = (await rpc('/a2a/agents/' + OWL, 'message/send', { message: message() })).result;
    const calls: [string, unknown, Record<string, string>?][] = [
      ['tasks/get', { id }],
      ['tasks/cancel', { id }],
      ['tasks/resubscribe', { id }],
      ['message/send', { message: message({ messageId: 'msg-9' }) }],
      ['message/stream', { message: message({ messageId: 'msg-9' }) }],
      ['GetTask', { id }, { 'a2a-version': '1.0' }],
      ['SubscribeToTask', { id }, { 'a2a-version': '1.0' }],
    ];
    const answer = async ([method, params, headers]: (typeof calls)[number]) => {
      const res = await fetch(`${served.baseUrl}/a2a/agents/${OWL}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      return res.text();
    };
    port.read = async () => {
      throw new Error(DETAIL);
    };
    for (const call of calls) {
      const text = await answer(call);
      expect(text, call[0]).toContain('DorkOS could not answer that. Try again later.');
      expect(text, call[0]).not.toContain('ENOENT');
    }
    expect(logged.map(String).join()).toContain(DETAIL);
  });

  it('partway through a stream says no more than that', async () => {
    port.reply = null;
    port.stream = async function* () {
      yield frame('run.status', { status: 'running' });
      throw new Error(DETAIL);
    };
    const res = await fetch(`${served.baseUrl}/a2a/agents/${OWL}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'message/stream',
        params: { message: message() },
      }),
    });
    const text = await res.text();
    expect(text).toContain('DorkOS could not answer that.');
    expect(text).not.toContain('ENOENT');
  });
});

describe('a run that goes back in line', () => {
  it('replaces the words so far with nothing, then streams the new ones', async () => {
    port.reply = null;
    port.frames = [
      frame('run.status', { status: 'running' }),
      frame('run.text', { delta: 'First try' }),
      frame('run.status', { status: 'queued', waiting: 'paused' }),
      frame('run.text', { delta: '', snapshot: true }),
      frame('run.text', { delta: 'Second try' }),
      frame('run.ended', {
        ending: 'completed',
        reply: { text: 'Second try', at: 'now', moreInChat: false, outsideWords: false },
      }),
    ];
    const res = await fetch(`${served.baseUrl}/a2a/agents/${OWL}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'message/stream',
        params: { message: message() },
      }),
    });
    // What an A2A client holds: an artifact update replaces the words unless it appends.
    let words = '';
    for (const [, data] of (await res.text()).matchAll(/^data: (.*)$/gm)) {
      const { result } = JSON.parse(data!) as { result: WireTask & { append?: boolean } };
      if (result.kind !== 'artifact-update') continue;
      const text = result.artifact!.parts[0]?.text ?? '';
      words = result.append ? words + text : text;
    }
    expect(words).toBe('Second try');
  });
});

describe('a client that leaves', () => {
  it('lets go of a quiet run’s stream at once, and does not stop the run', async () => {
    port.reply = null;
    port.quiet = true;
    const res = await fetch(`${served.baseUrl}/a2a/agents/${OWL}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'message/stream',
        params: { message: message() },
      }),
    });
    const reader = res.body!.getReader();
    await reader.read();
    await reader.cancel();
    await vi.waitFor(() => expect(port.left).toBe(true));
    expect(port.halts).toEqual([]);
  });
});

describe('the v1.0 wire', () => {
  it("is discoverable and drivable by the SDK's own client", async () => {
    const factory = new ClientFactory({ transports: [new JsonRpcTransportFactory()] });
    const client = await factory.createFromUrl(`${served.baseUrl}/a2a/agents/${OWL}/card`, '');
    const result = (await client.sendMessage({
      tenant: '',
      message: {
        messageId: 'msg-v1',
        contextId: '',
        taskId: '',
        role: Role.ROLE_USER,
        parts: [textPart('Run the tests.')],
        metadata: undefined,
        extensions: [],
        referenceTaskIds: [],
      },
      configuration: undefined,
      metadata: undefined,
    })) as Task;
    expect(result.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
    expect(result.status?.message?.parts[0]?.content).toEqual({
      $case: 'text',
      value: 'All tests pass.',
    });
    expect(port.sends[0]).toMatchObject({ idempotencyKey: 'msg-v1', waitSeconds: 60 });
  });
});
