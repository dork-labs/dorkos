/**
 * RT-SES-03. From apps/e2e in the sealed Linux fixture:
 * node --import tsx codex-native/launch.ts --host-restart
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import Database from 'better-sqlite3';
import type { ChatRun } from '@dorkos/shared/run-schemas';
import type { HistoryMessage } from '@dorkos/shared/types';
import { API_PORT, PROVIDER_URL } from './lane.js';

type Boot = (version: string) => Promise<{ pid: number | undefined; close(): Promise<void> }>;
const seed = { role: 'user', content: 'Please remember the cedar box.' };
const recorded = { role: 'assistant', content: 'The cedar box is recorded.' };
const follow = { role: 'user', content: 'Please continue the list.' };
const continued = { role: 'assistant', content: 'Continuing the original list.' };
const separate = { role: 'assistant', content: 'Starting a separate list.' };
const steps = [
  { input: [seed], output: recorded },
  { input: [seed, recorded, follow], output: continued },
  { input: [follow], output: separate },
];

/** Retain only our fixture words and their observed roles, in wire order. */
function exchange(input: unknown) {
  assert.ok(Array.isArray(input), 'Expected Responses input');
  const markers = [seed, recorded, follow, continued, separate];
  const messages = [];
  for (const item of input) {
    if (!Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (!['input_text', 'output_text'].includes(part.type)) continue;
      for (const { content } of markers) {
        if (typeof part.text === 'string' && part.text.includes(content))
          messages.push({ role: item.role, content });
      }
    }
  }
  return messages;
}

/** Read the native binding only after the corresponding API process has exited. */
function bindings(dorkHome: string) {
  const db = new Database(join(dorkHome, 'dork.db'), { readonly: true, fileMustExist: true });
  try {
    const rows = db.prepare('SELECT session_id, thread_id FROM codex_threads').all() as {
      session_id: string;
      thread_id: string;
    }[];
    return new Map(rows.map(({ session_id, thread_id }) => [session_id, thread_id]));
  } finally {
    db.close();
  }
}

/** Verify one continued chat and a fresh chat with the very same follow-up prompt. */
export function restartScenario() {
  const threads: string[] = [];
  function reply(thread: string, input: unknown) {
    const step = steps[threads.length];
    assert.ok(step, 'Unexpected extra text request');
    assert.deepEqual(exchange(input), step.input, 'Wrong exchange in native input');
    if (step.output === separate) {
      const serialized = JSON.stringify(input);
      for (const previous of [seed, recorded, continued])
        assert.ok(!serialized.includes(previous.content), 'Fresh thread received prior words');
    }
    threads.push(thread);
    return step.output.content;
  }

  async function run(boot: Boot, dorkHome: string, project: string, interrupted: AbortSignal) {
    const client = randomUUID();
    const deadline = () => AbortSignal.any([interrupted, AbortSignal.timeout(150_000)]);
    async function api<T>(path: string, data?: object, signal = deadline()): Promise<T> {
      const response = await fetch(`http://127.0.0.1:${API_PORT}/api/${path}`, {
        signal,
        headers: { 'X-Client-Id': client, 'Content-Type': 'application/json' },
        ...(data && { method: 'POST', body: JSON.stringify(data) }),
      });
      assert.equal(response.status, data ? 202 : 200, path);
      return (await response.json()) as T;
    }
    async function start() {
      const version = `0.0.0-codex-fixture-${randomUUID()}`;
      const host = await boot(version);
      assert.ok(host.pid);
      assert.equal((await api<{ version: string }>('health')).version, version);
      return host;
    }
    async function history(chat: string) {
      const { messages } = await api<{ messages: HistoryMessage[] }>(`sessions/${chat}/messages`);
      return messages.map(({ role, content, parts, toolCalls }) => {
        assert.ok(!toolCalls?.length);
        assert.ok(!parts?.some((part) => part.type !== 'text'));
        return { role, content };
      });
    }
    async function send(content: string, previous?: { chat: string; runId: string }) {
      const signal = deadline();
      const { sessionId: chat } = await api<{ sessionId: string }>(
        `sessions/${previous?.chat ?? randomUUID()}/messages`,
        { content, cwd: project, ...(!previous && { create: true, runtime: 'codex' }) },
        signal
      );
      assert.ok(chat);
      if (previous) assert.equal(chat, previous.chat);
      while (true) {
        const { runs } = await api<{ runs: ChatRun[] }>(`sessions/${chat}/runs`, undefined, signal);
        const run = runs.at(-1);
        if (run && run.id !== previous?.runId) {
          assert.equal(run.waitingOnPerson, false);
          if (run.ending) {
            assert.equal(run.ending, 'completed');
            assert.equal(run.openedBy, 'caller');
            assert.equal(run.attempt, 1);
            assert.equal((await api<{ runtime: string }>(`sessions/${chat}`)).runtime, 'codex');
            return { chat, runId: run.id };
          }
        }
        await setTimeout(150, undefined, { signal });
      }
    }

    const first = await start();
    const original = await send(seed.content);
    assert.deepEqual(await history(original.chat), [seed, recorded]);
    await first.close();
    assert.equal(threads.length, 1);
    const native = threads[0];
    assert.ok(native);
    assert.deepEqual(bindings(dorkHome), new Map([[original.chat, native]]));

    const second = await start();
    assert.notEqual(second.pid, first.pid);
    assert.deepEqual(await history(original.chat), [seed, recorded]);
    const resumed = await send(follow.content, original);
    assert.deepEqual(threads, [native, native]);
    const fresh = await send(follow.content);
    assert.notEqual(fresh.chat, original.chat);
    assert.deepEqual(await history(fresh.chat), [follow, separate]);
    assert.deepEqual(await history(resumed.chat), [seed, recorded, follow, continued]);
    await second.close();
    assert.equal(threads.length, 3);
    assert.ok(threads[2]);
    assert.notEqual(threads[2], native);
    assert.deepEqual(
      bindings(dorkHome),
      new Map([
        [original.chat, native],
        [fresh.chat, threads[2]],
      ])
    );
    const response = await fetch(`${PROVIDER_URL}/fixture/status`, { signal: deadline() });
    assert.equal(response.status, 200);
    assert.equal(((await response.json()) as { failure: string | null }).failure, null);
  }
  return { reply, run };
}
