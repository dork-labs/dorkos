/**
 * A key that reaches only its own chats, on A2A (spec `send-to-an-agent` §8.7,
 * §9.5, §11.1, P38, DOR-5324), at a real boot with two real API keys as the app
 * makes them: each one reads and stops its own tasks, and gets the answer a task
 * that does not exist gets for the other's, on every door and in both versions.
 * A2A gives such a key nothing the direct calls do not: each A2A method is held
 * against its own (`agent.send`, `runs.get`, `runs.halt`, the run's stream).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BOOT_HOOK_TIMEOUT_MS,
  bootComposedServer,
  CASE_TIMEOUT_MS,
  CLOSE_HOOK_TIMEOUT_MS,
  confirmSetupAt,
  stepUpAt,
  type ComposedServer,
} from './harness.js';

/** A run id nobody has. */
const NO_TASK = '01JZZZZZZZZZZZZZZZZZZZZZZZ';
const OWNER = {
  email: `owner-${randomUUID().slice(0, 8)}@dork.test`,
  password: 'a-long-password-1',
};

/** Each way to reach a task by its id: its version, method and params. */
const DOORS: readonly [version: string, method: string, params: (id: string) => unknown][] = [
  ['0.3', 'tasks/get', (id) => ({ id })],
  ['0.3', 'tasks/resubscribe', (id) => ({ id })],
  ['0.3', 'tasks/cancel', (id) => ({ id })],
  [
    '0.3',
    'message/send',
    (id) => ({
      message: {
        kind: 'message',
        role: 'user',
        messageId: 'm-follow-up',
        taskId: id,
        parts: [{ kind: 'text', text: 'And then?' }],
      },
    }),
  ],
  ['1.0', 'GetTask', (id) => ({ id })],
  ['1.0', 'SubscribeToTask', (id) => ({ id })],
  ['1.0', 'CancelTask', (id) => ({ id })],
];

describe('contract: a key that reaches only its own chats, on A2A', () => {
  let server: ComposedServer | undefined;
  let agent: string;
  let mine: string;
  let mineId: string;
  let owner: Record<string, string>;
  let other: string;
  let task: string;

  /** One JSON-RPC call with a key: its status and whole body. */
  async function call(key: string, path: string, version: string, method: string, params: unknown) {
    const res = await fetch(`${server!.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        'a2a-version': version,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    return { status: res.status, body: await res.text() };
  }

  /** One direct call with a key: its status and parsed body, or a stream's last frame. */
  async function direct(key: string, method: string, path: string, body?: unknown) {
    const res = await fetch(`${server!.baseUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    const json = text.startsWith('{')
      ? text
      : (text
          .match(/^data: (.*)$/gm)
          ?.at(-1)
          ?.slice(6) ?? '{}');
    return { status: res.status, json: JSON.parse(json) as Record<string, unknown> };
  }

  /** A new key, as the owner makes one in Settings. */
  async function newKey(
    name: string,
    cookie: Record<string, string>
  ): Promise<{ id: string; key: string }> {
    const headers = { ...cookie, origin: server!.baseUrl, 'content-type': 'application/json' };
    const held = await fetch(`${server!.baseUrl}/api/auth/api-key/create`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name }),
    });
    const made = await confirmSetupAt(server!.baseUrl, held, OWNER.password, headers);
    return (await made.json()) as { id: string; key: string };
  }

  beforeAll(async () => {
    server = await bootComposedServer();
    const agents = await (await fetch(`${server.baseUrl}/api/mesh/agents`)).json();
    agent = (agents as { agents: { id: string; isSystem?: boolean }[] }).agents.find(
      (one) => one.isSystem
    )!.id;
    await fetch(`${server.baseUrl}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: { origin: server.baseUrl, 'content-type': 'application/json' },
      body: JSON.stringify({ ...OWNER, name: 'Owner' }),
    });
    owner = await stepUpAt(server.baseUrl, OWNER.password);
    ({ id: mineId, key: mine } = await newKey('build bot', owner));
    ({ key: other } = await newKey('docs bot', owner));
    const sent = await call(mine, `/a2a/agents/${agent}`, '0.3', 'message/send', {
      message: {
        kind: 'message',
        role: 'user',
        messageId: 'm-own-key',
        parts: [{ kind: 'text', text: 'Hello.' }],
      },
    });
    task = (JSON.parse(sent.body) as { result: { id: string } }).result.id;
  }, BOOT_HOOK_TIMEOUT_MS);
  afterAll(() => server?.close(), CLOSE_HOOK_TIMEOUT_MS);

  it('reads its own task on both endpoints', async () => {
    for (const path of ['/a2a', `/a2a/agents/${agent}`]) {
      const { status, body } = await call(mine, path, '0.3', 'tasks/get', { id: task });
      expect(status).toBe(200);
      expect(JSON.parse(body)).toMatchObject({
        result: { id: task, metadata: { agentId: agent } },
      });
    }
  });

  it.each(DOORS.map((door) => [`${door[1]} (v${door[0]})`, door] as const))(
    'answers another caller’s task exactly as one that does not exist: %s',
    async (_name, [version, method, params]) => {
      for (const path of ['/a2a', `/a2a/agents/${agent}`]) {
        const theirs = await call(other, path, version, method, params(task));
        const none = await call(other, path, version, method, params(NO_TASK));
        expect(theirs.status).toBe(none.status);
        expect(theirs.body.replaceAll(task, NO_TASK)).toBe(none.body);
        expect(theirs.body).toContain('Task not found');
      }
    },
    CASE_TIMEOUT_MS
  );

  it('lists nobody’s tasks, its own included', async () => {
    const answers = await Promise.all(
      [mine, other].map((key) => call(key, '/a2a', '1.0', 'ListTasks', {}))
    );
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]!.body).toContain('not supported');
    expect(answers[0]!.body).not.toContain(task);
  });

  it('sends as agent.send does: the same message on either door is one run', async () => {
    const words = 'Draft the notes.';
    const keys = { idempotencyKey: 'm-both-doors', conversationKey: 'notes' };
    const v1 = {
      message: {
        messageId: keys.idempotencyKey,
        contextId: keys.conversationKey,
        role: 'ROLE_USER',
        parts: [{ text: words }],
      },
    };
    const sent = await call(mine, `/a2a/agents/${agent}`, '1.0', 'SendMessage', v1);
    const { id } = (JSON.parse(sent.body) as { result: { task: { id: string } } }).result.task;
    const again = await direct(mine, 'POST', '/api/messages', { to: agent, words, ...keys });
    expect(again).toMatchObject({ status: 202, json: { runId: id, repeat: true } });
    // The other key's same message is its own run in its own chat, on both doors.
    const theirs = await direct(other, 'POST', '/api/messages', { to: agent, words, ...keys });
    expect(theirs.json).toMatchObject({ repeat: false });
    expect(theirs.json.chat).not.toBe(again.json.chat);
  });

  it('streams a send to the reply runs.get reads for the same run', async () => {
    const message = {
      kind: 'message',
      role: 'user',
      messageId: 'm-streamed',
      parts: [{ kind: 'text', text: 'Hello again.' }],
    };
    const { body } = await call(mine, `/a2a/agents/${agent}`, '0.3', 'message/stream', { message });
    const frames = [...body.matchAll(/^data: (.*)$/gm)].map(
      (frame) =>
        (JSON.parse(frame[1]!) as { result: { id?: string; status?: Record<string, unknown> } })
          .result
    );
    const run = await direct(mine, 'GET', `/api/runs/${frames[0]!.id}`);
    const { text } = run.json.reply as { text: string };
    expect(frames.at(-1)!.status).toMatchObject({
      state: 'completed',
      message: { parts: [{ text }] },
    });
    expect((await direct(other, 'GET', `/api/runs/${frames[0]!.id}`)).status).toBe(404);
  });

  it('reads, follows and stops its own task with the answer the direct call gives', async () => {
    const run = await direct(mine, 'GET', `/api/runs/${task}`);
    const { text } = run.json.reply as { text: string };
    expect(run.json).toMatchObject({ runId: task, ending: 'completed' });
    const stream = await direct(mine, 'GET', `/api/runs/${task}/events`);
    expect(stream.json).toMatchObject({ type: 'run.ended', payload: { reply: { text } } });
    const halt = await direct(mine, 'POST', `/api/runs/${task}/halt`);
    expect(halt.json).toMatchObject({ status: run.json.status, stopped: false });

    for (const method of ['tasks/get', 'tasks/resubscribe', 'tasks/cancel']) {
      const { body } = await call(mine, '/a2a', '0.3', method, { id: task });
      const answer = JSON.parse(body.replace(/^data: /, '')) as { result: Record<string, unknown> };
      expect(answer.result, method).toMatchObject({
        id: task,
        status: { state: 'completed', message: { parts: [{ text }] } },
      });
    }
  });

  it('is refused another caller’s task wherever the direct call refuses its run', async () => {
    for (const [method, path] of [
      ['GET', ''],
      ['GET', '/events'],
      ['POST', '/halt'],
    ] as const) {
      const theirs = await direct(other, method, `/api/runs/${task}${path}`);
      expect(theirs).toMatchObject({ status: 404, json: { code: 'not_found' } });
    }
    const { status } = (await direct(mine, 'GET', `/api/runs/${task}`)).json;
    expect(['ended', 'settled']).toContain(status);
  });

  it('sees cards only for the agents it may send to, as agent.send admits it', async () => {
    const policy = { programs: { mode: 'listed', ids: [mineId] }, agents: { mode: 'none' } };
    const set = await fetch(`${server!.baseUrl}/api/agents/${agent}/send-policy`, {
      method: 'PUT',
      headers: { ...owner, origin: server!.baseUrl, 'content-type': 'application/json' },
      body: JSON.stringify({ policy: { ...policy, outsidePeers: false } }),
    });
    expect(set.status).toBe(200);
    for (const [key, admitted] of [
      [mine, true],
      [other, false],
    ] as const) {
      const fleet = (await direct(key, 'GET', '/.well-known/agent-card.json')).json;
      const ids = ((fleet.skills ?? []) as { id: string }[]).map((skill) => skill.id);
      expect(ids).toEqual(admitted ? [agent] : []);
      const card = await direct(key, 'GET', `/a2a/agents/${agent}/card`);
      expect(card.status).toBe(admitted ? 200 : 404);
      const send = await direct(key, 'POST', '/api/messages', { to: agent, words: 'Hello.' });
      expect(send.status).toBe(admitted ? 202 : 404);
      const message = {
        kind: 'message',
        role: 'user',
        messageId: `m-card-${admitted}`,
        parts: [{ kind: 'text', text: 'Hello.' }],
      };
      const sent = await call(key, `/a2a/agents/${agent}`, '0.3', 'message/send', { message });
      expect(sent.status).toBe(admitted ? 200 : 404);
    }
  });
});
