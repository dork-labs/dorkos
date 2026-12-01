import { afterEach, expect, it } from 'vitest';
import { Doe } from '../doe.js';
import { SqliteModelStore } from '../store.js';
import { DeferredToolRegistry } from '../registry/registry.js';
import { INTERRUPTED_TOOL_RESULT_TEXT } from '../interrupted-tool-calls.js';
import { protocolFixture } from './protocol-fixture.js';
import type { DoeConfig, ModelDescriptor, ModelMessage, ToolResult } from '../contracts.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

function setup(
  protocol: ModelDescriptor['protocol'],
  endpoint: string,
  execute: () => Promise<ToolResult>
): DoeConfig {
  const store = new SqliteModelStore(':memory:');
  cleanups.push(() => store.close());
  const registry = new DeferredToolRegistry();
  registry.register({
    name: 'echo',
    description: 'Echo',
    initialLoad: true,
    schema: { type: 'object', properties: {} },
    execute,
  });
  return {
    sessionId: 'test',
    workingDirectory: '/tmp',
    model: {
      protocol,
      endpoint,
      id: 'local',
      contextWindow: 10000,
      maxOutputTokens: 100,
      payer: 'host',
      historyFamily: protocol,
      credentials: async () => 'explicit-fixture',
    },
    store,
    registry,
    resources: {
      load: async () => 'Host context',
      beforeFile: async () => '',
      skills: async () => [],
      loadSkill: async () => '',
    },
    pathPolicy: { readRoots: [], writeRoots: [] },
  };
}

type Item = { kind: 'call' | 'result'; id: string; text: string; error?: boolean };

/** Tool calls and results, in the order the provider received them, for each wire shape. */
function exchanges(protocol: ModelDescriptor['protocol'], body: Record<string, unknown>): Item[] {
  const items: Item[] = [];
  if (protocol === 'anthropic-messages') {
    for (const message of body.messages as Array<{ content: unknown }>)
      for (const block of Array.isArray(message.content) ? message.content : []) {
        if (block.type === 'tool_use') items.push({ kind: 'call', id: block.id, text: '' });
        if (block.type === 'tool_result')
          items.push({
            kind: 'result',
            id: block.tool_use_id,
            text: JSON.stringify(block.content),
            error: block.is_error,
          });
      }
  } else if (protocol === 'openai-completions') {
    for (const message of body.messages as Array<Record<string, unknown>>) {
      for (const call of (message.tool_calls as Array<{ id: string }> | undefined) ?? [])
        items.push({ kind: 'call', id: call.id, text: '' });
      if (message.role === 'tool')
        items.push({
          kind: 'result',
          id: message.tool_call_id as string,
          text: JSON.stringify(message.content),
        });
    }
  } else {
    for (const item of body.input as Array<Record<string, unknown>>) {
      if (item.type === 'function_call')
        items.push({ kind: 'call', id: item.call_id as string, text: '' });
      if (item.type === 'function_call_output')
        items.push({
          kind: 'result',
          id: item.call_id as string,
          text: JSON.stringify(item.output),
        });
    }
  }
  return items;
}

const interrupted = (message: ModelMessage) =>
  message.role === 'toolResult' &&
  JSON.stringify(message.content).includes('Tool call interrupted');

for (const protocol of ['anthropic-messages', 'openai-completions', 'openai-responses'] as const) {
  it(`${protocol}: a turn cut mid-call restores with the call answered once, and the repair is stored once`, async () => {
    const fixture = await protocolFixture(protocol, { tool: 'echo' });
    cleanups.push(fixture.close);
    // The first run's tool never returns: the turn is cut while the call is in flight.
    let started!: () => void;
    const toolStarted = new Promise<void>((resolve) => (started = resolve));
    const first = setup(protocol, fixture.endpoint, () => new Promise<ToolResult>(() => started()));
    const cut = new Doe(first);
    const running = cut.run('do it').catch(() => undefined);
    await toolStarted;
    // A restart reads only what was stored: copy it into a fresh store and engine.
    const after = setup(protocol, fixture.endpoint, async () => ({ content: [] }));
    after.store.createSession('test');
    for (const record of first.store.archive('test'))
      after.store.appendMessage('test', record.payload);
    cut.abort();
    await running;
    expect(after.store.archive('test').at(-1)?.payload.role).toBe('assistant');

    const restored = new Doe(after);
    await restored.run('carry on');
    const sent = exchanges(protocol, fixture.bodies[1]!);
    expect(sent.map((item) => item.kind)).toEqual(['call', 'result']);
    expect(sent[1]!.id).toBe(sent[0]!.id);
    expect(sent[1]!.text).toContain('Tool call interrupted');
    expect(sent[1]!.text).not.toContain('No result provided');
    if (protocol === 'anthropic-messages') expect(sent[1]!.error).toBe(true);

    const stored = after.store.archive('test').map((record) => record.payload);
    const at = stored.findIndex(interrupted);
    expect(stored[at - 1]?.role).toBe('assistant');
    expect(stored[at + 1]).toMatchObject({ role: 'user', content: 'carry on' });
    expect(stored[at]).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: INTERRUPTED_TOOL_RESULT_TEXT }],
    });

    await restored.run('and again');
    expect(
      after.store.archive('test').filter((record) => interrupted(record.payload))
    ).toHaveLength(1);
    expect(exchanges(protocol, fixture.bodies[2]!).map((item) => item.kind)).toEqual([
      'call',
      'result',
    ]);
  });
}

it('two calls in one cut message: the answered one keeps its result, the other gets the stand-in after it', async () => {
  const fixture = await protocolFixture('anthropic-messages');
  cleanups.push(fixture.close);
  const c = setup('anthropic-messages', fixture.endpoint, async () => ({ content: [] }));
  c.store.createSession('test');
  c.store.appendMessage('test', { role: 'user', content: 'do both', timestamp: 1 });
  c.store.appendMessage('test', {
    role: 'assistant',
    content: [
      { type: 'toolCall', id: 'first', name: 'echo', arguments: {} },
      { type: 'toolCall', id: 'second', name: 'echo', arguments: {} },
    ],
    api: 'anthropic-messages',
    provider: 'doe',
    model: 'local',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'toolUse',
    timestamp: 2,
  });
  c.store.appendMessage('test', {
    role: 'toolResult',
    toolCallId: 'first',
    toolName: 'echo',
    content: [{ type: 'text', text: 'first-output' }],
    isError: false,
    timestamp: 3,
  });
  await new Doe(c).run('carry on');
  const sent = exchanges('anthropic-messages', fixture.bodies[0]!);
  expect(sent.map(({ kind, id }) => `${kind}:${id}`)).toEqual([
    'call:first',
    'call:second',
    'result:first',
    'result:second',
  ]);
  expect(sent[2]).toMatchObject({ error: false });
  expect(sent[2]!.text).toContain('first-output');
  expect(sent[3]).toMatchObject({ error: true });
  expect(sent[3]!.text).toContain('Tool call interrupted');
});
