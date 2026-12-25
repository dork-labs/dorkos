import { afterEach, expect, it } from 'vitest';
import { Doe } from '../doe.js';
import { SqliteModelStore } from '../store.js';
import { DeferredToolRegistry, createToolSearch } from '../registry/registry.js';
import { protocolFixture } from './protocol-fixture.js';
import type { DoeConfig } from '../contracts.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

/** A run whose first request searches for a tool, so the second one carries a new tool list. */
async function searchThenAsk(id: string) {
  const fixture = await protocolFixture('anthropic-messages', {
    tool: 'tool_search',
    thinking: true,
  });
  cleanups.push(fixture.close);
  const store = new SqliteModelStore(':memory:');
  cleanups.push(() => store.close());
  const registry = new DeferredToolRegistry();
  const search = createToolSearch(registry);
  registry.register({
    ...search,
    schema: { type: 'object' },
    execute: (_arguments, context) => search.execute({ query: 'invoice', limit: 1 }, context),
  });
  registry.register({
    name: 'invoices',
    description: 'invoice billing',
    schema: { type: 'object' },
    execute: async () => ({ content: [] }),
  });
  const config: DoeConfig = {
    sessionId: 'test',
    workingDirectory: '/tmp',
    model: {
      protocol: 'anthropic-messages',
      endpoint: fixture.endpoint,
      id,
      contextWindow: 10_000,
      maxOutputTokens: 100,
      payer: 'host',
      historyFamily: 'anthropic-messages',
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
  const doe = new Doe(config);
  expect((await doe.run('find invoice tools')).stopReason).toBe('stop');
  expect((await doe.run('and now?')).stopReason).toBe('stop');
  return fixture.bodies;
}

/** The block types of each assistant message in one request, in order. */
function assistantBlocks(body: Record<string, unknown>): string[][] {
  return (body.messages as Array<{ role: string; content: Array<{ type: string }> }>)
    .filter((message) => message.role === 'assistant')
    .map((message) => message.content.map((block) => block.type));
}

it('sends Claude only the thinking written after its tools last changed', async () => {
  const [first, second, third] = await searchThenAsk('claude-sonnet-5-6');
  // The tool list really did change under the first thinking block.
  expect(second!.tools).not.toEqual(first!.tools);
  expect(assistantBlocks(second!)).toEqual([['tool_use']]);
  // Nothing changed after the second answer, so its thinking goes back untouched.
  expect(third!.tools).toEqual(second!.tools);
  expect(assistantBlocks(third!)).toEqual([['tool_use'], ['thinking', 'text']]);
});

it('never sends Claude 5.6 a setting it refuses', async () => {
  for (const body of await searchThenAsk('claude-sonnet-5-6'))
    for (const field of ['thinking', 'tool_choice', 'temperature', 'top_p', 'top_k'])
      expect(body).not.toHaveProperty(field);
});

it('keeps the whole history for other models', async () => {
  const [, second] = await searchThenAsk('local');
  expect(assistantBlocks(second!)).toEqual([['thinking', 'tool_use']]);
});
