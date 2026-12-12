/**
 * The helper join (spec `computer-side-starts-alone` §5.1, C11-3): Claude
 * Code's `PreToolUse` hook names the helper behind a DorkOS tool call, and the
 * in-process handler finds it by the call's `_meta` tool-use id. A helper's
 * call reaches the tool set with the helper's id; a main-thread call with none.
 *
 * @vitest-environment node
 */
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { HookInput } from '@anthropic-ai/claude-agent-sdk';
import { helperCallMatcher, TOOL_USE_ID_META_KEY } from '../helper-calls.js';
import { registerInSessionTools, type InSessionToolSession } from '../index.js';
import type { InSessionCallLive } from '../types.js';

const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

/** One session's server with a probe tool, its hook, and what each call was handed. */
async function wired() {
  const session = { eventQueue: [] } as unknown as InSessionToolSession;
  const seen: (InSessionCallLive | undefined)[] = [];
  const server = new McpServer({ name: 'dorkos', version: '0.0.0' });
  registerInSessionTools(
    server,
    {
      tools: [{ name: 'probe_read', description: 'Reads nothing.', inputSchema: z.object({}) }],
      call: async (_name, _args, _signal, live) => (seen.push(live), { content: [] }),
    },
    new Set(),
    session
  );
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'helper-calls', version: '0.0.0' });
  clients.push(client);
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const hook = helperCallMatcher(session).hooks[0]!;
  /** Claude Code's `PreToolUse` for one call, from a helper when `agentId` is given. */
  const preToolUse = (toolUseId: string, agentId?: string) =>
    hook(
      {
        hook_event_name: 'PreToolUse',
        session_id: 'chat-helper-join',
        transcript_path: '/tmp/none.jsonl',
        cwd: '/tmp',
        tool_name: 'mcp__dorkos__probe_read',
        tool_input: {},
        tool_use_id: toolUseId,
        ...(agentId ? { agent_id: agentId, agent_type: 'general-purpose' } : {}),
      } as HookInput,
      toolUseId,
      { signal: new AbortController().signal }
    );
  const call = (toolUseId: string) =>
    client.callTool({
      name: 'probe_read',
      arguments: {},
      _meta: { [TOOL_USE_ID_META_KEY]: toolUseId },
    });
  return { seen, preToolUse, call };
}

describe('which helper made a DorkOS tool call', () => {
  it('a helper’s call reaches the tool set with the helper’s id, once', async () => {
    const { seen, preToolUse, call } = await wired();
    await preToolUse('toolu_helper_1', 'agent-helper-1');
    await call('toolu_helper_1');
    // The entry is forgotten after the call: the same id again names no helper.
    await call('toolu_helper_1');
    expect(seen).toEqual([{ helperId: 'agent-helper-1' }, {}]);
  });

  it('a main-thread call names no helper', async () => {
    const { seen, preToolUse, call } = await wired();
    await preToolUse('toolu_main_1');
    await call('toolu_main_1');
    expect(seen).toEqual([{}]);
  });
});
