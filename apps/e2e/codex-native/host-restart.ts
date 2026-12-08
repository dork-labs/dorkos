/**
 * RT-SES-03 and RT-SES-04. From apps/e2e in the sealed Linux fixture:
 * node --import tsx codex-native/launch.ts --host-restart
 */
import assert from 'node:assert/strict';
import type { HistoryMessage, SessionListResponse } from '@dorkos/shared/types';
import { bindings, hostApi, type Boot } from './host-api.js';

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
    const { start, api, send, checkProvider } = hostApi(boot, project, interrupted);
    const listQuery = new URLSearchParams({ cwd: project, runtime: 'codex' });
    async function expectListed(...chatIds: string[]) {
      const { sessions, nextCursor, warnings } = await api<SessionListResponse>(
        `sessions?${listQuery}`
      );
      assert.equal(warnings, undefined);
      assert.equal(nextCursor, null);
      assert.ok(sessions.every((session) => session.runtime === 'codex'));
      assert.deepEqual(sessions.map((session) => session.id).sort(), chatIds.sort());
    }

    async function history(chat: string) {
      const { messages } = await api<{ messages: HistoryMessage[] }>(`sessions/${chat}/messages`);
      return messages.map(({ role, content, parts, toolCalls }) => {
        assert.ok(!toolCalls?.length);
        assert.ok(!parts?.some((part) => part.type !== 'text'));
        return { role, content };
      });
    }

    const first = await start();
    const original = await send(seed.content);
    assert.deepEqual(await history(original.chat), [seed, recorded]);
    await expectListed(original.chat);
    await first.close();
    assert.equal(threads.length, 1);
    const native = threads[0];
    assert.ok(native);
    assert.deepEqual(bindings(dorkHome), new Map([[original.chat, native]]));

    const second = await start();
    assert.notEqual(second.pid, first.pid);
    await expectListed(original.chat);
    assert.deepEqual(await history(original.chat), [seed, recorded]);
    const resumed = await send(follow.content, original);
    assert.deepEqual(threads, [native, native]);
    const fresh = await send(follow.content);
    assert.notEqual(fresh.chat, original.chat);
    assert.deepEqual(await history(fresh.chat), [follow, separate]);
    assert.deepEqual(await history(resumed.chat), [seed, recorded, follow, continued]);
    await expectListed(original.chat, fresh.chat);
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
    await checkProvider();
  }
  return { reply, run };
}
