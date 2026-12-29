/**
 * An agent's setup, for a key with `own` reach and for a peer (spec
 * `send-to-an-agent` §8.7, DOR-5325), on a real server: the person's only on
 * every surface, with the files unchanged. A key with `all` reach at Full
 * autonomy and the agent itself keep it.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createDb } from '@dorkos/db';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeProgramKey } from '../program-keys.js';
import {
  BOOT_HOOK_TIMEOUT_MS,
  CLOSE_HOOK_TIMEOUT_MS,
  bootComposedServer,
  type ComposedServer,
} from './harness.js';

let server: ComposedServer;
let home: string;
let agentId: string;
const callers: Record<string, Record<string, string>> = {
  own: { authorization: 'Bearer made-up-own' },
  all: { authorization: 'Bearer made-up-all' },
};

async function send(
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {}
) {
  const res = await fetch(server.baseUrl + url, {
    method,
    headers: {
      ...headers,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
}

/** What one tool answers one caller, as the text of its result. */
async function tool(who: string, name: string, args: object): Promise<string> {
  const { text } = await send(
    'POST',
    '/mcp',
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    },
    { ...callers[who], 'mcp-protocol-version': '2025-03-26' }
  );
  const line = text.split('\n').find((each) => each.startsWith('data: '));
  const message = JSON.parse(line ? line.slice('data: '.length) : text) as {
    result?: { content: { text: string }[] };
  };
  expect(message.result, text).toBeDefined();
  return message.result!.content[0]!.text;
}

/** The files an agent is told from, as they are on disk. */
const files = () =>
  ['agent.json', 'SOUL.md', 'NOPE.md', 'MEMORY.md'].map((name) => {
    try {
      return readFileSync(path.join(home, '.dork', name), 'utf8');
    } catch {
      return null;
    }
  });

beforeAll(async () => {
  server = await bootComposedServer();
  const dbPath = path.join(server.dorkHome, 'dork.db');
  await writeProgramKey(dbPath, 'made-up-own');
  await writeProgramKey(dbPath, 'made-up-low', 'all');
  await writeProgramKey(dbPath, 'made-up-all');
  const db = createDb(dbPath);
  db.$client
    .prepare(
      `INSERT INTO program_callers (key_id, level_json, words_trusted, reach, updated_at)
       VALUES ('key-made-up-all', ?, 0, 'all', 'now')`
    )
    .run(JSON.stringify(PROGRAM_LEVELS['Full autonomy']));
  db.$client.close();
  const seeded = await send('POST', '/api/test/seed-agent', {
    slot: 'shared',
    instance: `setup-${randomUUID().slice(0, 8)}`,
  });
  ({ agentDir: home, agentId } = JSON.parse(seeded.text) as { agentDir: string; agentId: string });
  const minted = await send('POST', '/api/test/agent-token', { agentPath: home });
  const local = readFileSync(path.join(server.dorkHome, 'mcp-local-token'), 'utf8').trim();
  callers.peer = { authorization: `Bearer ${local}` };
  callers.agent = {
    ...callers.peer,
    'x-dorkos-agent': (JSON.parse(minted.text) as { token: string }).token,
  };
}, BOOT_HOOK_TIMEOUT_MS);
afterAll(() => server?.close(), CLOSE_HOOK_TIMEOUT_MS);

const TOOLS = [
  ['get_agent', {}],
  ['update_agent', { soulContent: 'made-up soul' }],
  ['update_agent_boundaries', { nopeContent: 'made-up nope' }],
  ['update_agent_config', { path: '.claude/settings.json', content: '{}' }],
  ['update_agent_execution', { effort: 'low' }],
] as const;

describe('an agent’s setup', () => {
  it.each(['own', 'peer'])('is the person’s only as a tool: %s', async (who) => {
    const before = files();
    for (const [name, args] of TOOLS) {
      expect(await tool(who, name, { agent_id: agentId, ...args }), name).toContain(
        '"person_only"'
      );
    }
    expect(files()).toEqual(before);
  });

  it('is the person’s only over HTTP for a key with own reach', async () => {
    const before = files();
    const at = `/api/agents/current?path=${encodeURIComponent(home)}`;
    // Reading an agent by its folder is answered by the files rule first (`file-doors.ts`).
    for (const [method, url, body, code] of [
      ['GET', at, undefined, 'forbidden'],
      ['PATCH', at, { memoryContent: 'made-up memory' }, 'person_only'],
      ['PATCH', `/api/mesh/agents/${agentId}`, { persona: 'made-up persona' }, 'person_only'],
    ] as const) {
      const refused = await send(method, url, body, callers.own);
      expect(refused.status, `${method} ${url}`).toBe(403);
      expect(JSON.parse(refused.text), `${method} ${url}`).toMatchObject({ code });
    }
    expect(files()).toEqual(before);
  });

  it('leaves the path that cancels a waiting action to the person and a key with all reach', async () => {
    const at = '/api/connectors/holds/made-up-hold';
    const own = await send('DELETE', at, undefined, callers.own);
    expect([own.status, JSON.parse(own.text)]).toMatchObject([403, { code: 'person_only' }]);
    // The local token opens `/mcp`, and no path here.
    expect((await send('DELETE', at, undefined, callers.peer)).status).toBe(401);
    // Past the reach, nothing is waiting under that id.
    for (const headers of [callers.all, {}]) {
      const { status, text } = await send('DELETE', at, undefined, headers);
      expect([status, JSON.parse(text)]).toMatchObject([404, { code: 'hold_not_waiting' }]);
    }
  });

  it('leaves a mini app’s routes to the person and a live agent', async () => {
    const at = '/api/ext/made-up-app/items';
    expect((await send('GET', at, undefined, callers.own)).status).toBe(403);
    // Past the reach, an app that is not installed is not found.
    const beside = { ...callers.own, 'x-dorkos-agent': callers.agent!['x-dorkos-agent']! };
    for (const headers of [callers.all, beside, {}]) {
      expect((await send('GET', at, undefined, headers)).status).toBe(404);
    }
  });

  it('leaves a live agent its own rules beside a key at the lowest level', async () => {
    const low = { authorization: 'Bearer made-up-low' };
    const beside = { ...low, 'x-dorkos-agent': callers.agent!['x-dorkos-agent']! };
    const at = `/api/agents/current?path=${encodeURIComponent(home)}`;
    const memory = { memoryContent: 'made-up memory from an agent' };
    expect((await send('PATCH', at, memory, low)).status).toBe(403);
    expect((await send('PATCH', at, memory, beside)).status).toBe(200);
    // Past the key's level, an app that is not installed is not found.
    expect((await send('POST', '/api/ext/made-up-app/items', {}, low)).status).toBe(403);
    expect((await send('POST', '/api/ext/made-up-app/items', {}, beside)).status).toBe(404);
  });

  it('holds a tool call with no token to what the local token opens, at this computer only', async () => {
    for (const [name, args] of [
      ['tasks_list', {}],
      ['tasks_get_run_history', { schedule_id: 'made-up' }],
      ['activity_list', {}],
      ['agents_recent_activity', {}],
    ] as const) {
      const call = {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      };
      const elsewhere: Record<string, string>[] = [
        { 'x-forwarded-for': '203.0.113.9' },
        { origin: 'https://made-up.example' },
        { origin: 'null' },
      ];
      for (const headers of elsewhere) {
        const refused = await send('POST', '/mcp', call, headers);
        expect(refused.status, `${name} ${JSON.stringify(headers)} ${refused.text}`).toBeOneOf([
          401, 403,
        ]);
      }
      expect(await tool('nobody', name, args), name).toContain('"person_only"');
    }
    expect(await tool('nobody', 'get_server_info', {})).not.toContain('person_only');
  });

  it.each(['all', 'agent'])('stays open to the others: %s', async (who) => {
    expect(await tool(who, 'get_agent', { agent_id: agentId })).toContain(agentId);
    const words = `made-up soul from ${who}`;
    await tool(who, 'update_agent', { agent_id: agentId, soulContent: words });
    expect(files()[1]).toContain(words);
  });
});
