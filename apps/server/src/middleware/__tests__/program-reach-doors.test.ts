/**
 * A key with `own` reach on the doors past the path table (spec
 * `send-to-an-agent` §8.7, DOR-5325): an agent header beside it never moves it
 * off its seats unless the token named a live agent, the lists of every chat
 * are the person's only, and every capability door (its REST path, `/invoke`
 * and `/mcp`) reads chats through the registry's gate and the caller's reader.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import type { ApiEnv } from '../../http/api-chain.js';
import {
  installProgramReach,
  mcpSeatScopeOf,
  seatScopeOf,
} from '../../lib/program-reach/program-reach.js';
import { installPrograms, keyUser } from '../../lib/program-reach/__tests__/program-fixture.js';
import { readerFor } from '../../services/record/audit/audit-capabilities.js';
import {
  canReadSession,
  readableSessionIds,
} from '../../services/record/audit/session-visibility.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { defineCapability } from '../../services/core/capabilities/capability-definition.js';
import { programReachGate } from '../program-reach-gate.js';
import { readableChatId } from '../../services/core/runtime-doors/chat-detail-capabilities.js';
import { CapabilityToolError } from '../../services/core/capabilities/mcp-envelope.js';
import { KEY_REACH_REFUSAL } from '@dorkos/shared/capabilities';
import { toolRefusalProblem } from '../../routes/capability-refusals.js';

const OWN_CHAT = '11111111-1111-4111-8111-111111111111';
const OTHER_CHAT = '22222222-2222-4222-8222-222222222222';
const KEY = 'program:key-own';
const scope = () => mcpSeatScopeOf({ keyId: 'key-own' })!;

afterEach(() => installProgramReach(null));

const install = () =>
  installPrograms(
    [{ id: 'key-own', row: { reach: 'own' } }],
    [{ callerKey: KEY, sessionId: OWN_CHAT }]
  );

async function request(method: string, path: string, headers: Record<string, string> = {}) {
  const app = new Hono<ApiEnv>();
  app.use(async (c, next) => {
    c.set('user', keyUser('key-own'));
    await next();
  });
  app.use(programReachGate);
  app.all('*', (c) => c.json({ ok: true }));
  const res = await app.request(
    path,
    { method, headers },
    {
      incoming: {
        headers: { host: 'localhost', ...headers },
        socket: { remoteAddress: '127.0.0.1' },
        method,
      },
    }
  );
  return res;
}

async function call(method: string, path: string, headers: Record<string, string> = {}) {
  return (await request(method, path, headers)).status;
}

async function callWithBody(method: string, path: string) {
  const res = await request(method, path);
  return { status: res.status, body: (await res.json()) as { detail?: string } };
}

describe('an agent header beside a key with own reach', () => {
  const facts = (agentIdentity?: object) => ({
    headers: { 'x-dorkos-agent': 'a-token' },
    user: keyUser('key-own'),
    agentIdentity,
  });

  it('keeps the key on its seats unless the token named a live agent', async () => {
    install();
    expect(seatScopeOf(facts() as never)?.callerKey).toBe(KEY);
    expect(seatScopeOf(facts({ agentPath: '/a', inactive: 'revoked' }) as never)?.callerKey).toBe(
      KEY
    );
    expect(seatScopeOf(facts({ agentPath: '/a' }) as never)).toBeUndefined();
    // On `/mcp`, a peer is always bound, and a key with own reach too.
    expect(mcpSeatScopeOf({ peer: 'local-token' })?.callerKey).toBe('peer:local-token');
    expect(scope().callerKey).toBe(KEY);
    expect(
      await call('GET', `/api/sessions/${OTHER_CHAT}/messages`, { 'x-dorkos-agent': 'nope' })
    ).toBe(404);
  });
});

describe('the lists of every chat', () => {
  it.each(['/api/search', '/api/tasks/runs', `/api/tasks/runs/run-1`])(
    'are the person’s only: GET %s',
    async (path) => {
      install();
      expect(await call('GET', path)).toBe(403);
    }
  );
});

describe('doors that act on this computer, its agents or its mini apps', () => {
  it.each([
    'PATCH /api/agents/current',
    'PATCH /api/mesh/agents/agent-1',
    'POST /api/feedback',
    'GET /api/ext/flow',
    'POST /api/ext/flow/items/1',
    'DELETE /api/ext/flow/proxy/items/1',
    'POST /api/agents/lookups',
    'DELETE /api/connectors/holds/hold-1',
    'POST /api/admin/restart',
    'POST /api/runtimes/codex/provision',
    'POST /api/runtimes/opencode/ollama/pull',
    'POST /api/discovery/scans',
    'POST /api/harness/syncs',
    'POST /api/harness/adopt',
    'GET /api/extensions/flow/room-access',
    'PUT /api/extensions/flow/room-access',
    'GET /api/extensions/flow/settings',
    'PUT /api/extensions/flow/settings/theme',
    'PUT /api/extensions/flow/project-settings',
    'DELETE /api/extensions/flow/secrets/made-up',
  ])('are the person’s only: %s', async (door) => {
    const [method, path] = door.split(' ') as [string, string];
    install();
    expect(await call(method, path)).toBe(403);
    installPrograms([{ id: 'key-own', row: { reach: 'all', files: true } }]);
    expect(await call(method, path)).toBe(200);
  });

  it('leaves the list of agents open', async () => {
    install();
    expect(await call('GET', '/api/mesh/agents')).toBe(200);
  });

  it.each([
    'agent.current',
    'agent.migrate_persona',
    'operator.get_agent',
    'operator.update_agent',
    'operator.update_agent_boundaries',
    'operator.update_agent_config',
    'operator.update_agent_execution',
    'extensions.list_settings',
    'extensions.get_project_settings',
    'extensions.list_secrets',
    // A mini app's tool, whether or not one by that name is on.
    'ext_made_up.add_item',
  ])('are the person’s only as a tool: %s', (id) => {
    install();
    expect(scope().refusal(id, {})?.code).toBe('person_only');
  });
});

describe('a chat past a key’s seats on /invoke', () => {
  it('answers sessions.get exactly as the chat doors answer a chat that does not exist', () => {
    install();
    const missing = () =>
      readableChatId('00000000-0000-4000-8000-00000000dead', {} as never, {
        mayReadChat: () => false,
      });
    expect(missing).toThrow(CapabilityToolError);
    let payload: unknown;
    try {
      missing();
    } catch (err) {
      payload = (err as CapabilityToolError).payload;
    }
    expect(scope().refusal('sessions.get', { id: OTHER_CHAT })).toEqual(payload);
  });
});

describe('what a key with own reach is told', () => {
  it('says where its owner widens it, on the gate and every capability door', async () => {
    install();
    expect(KEY_REACH_REFUSAL).toBe(
      'This key reaches only its own chats. Its owner can set What it may read to All chats in ' +
        'DorkOS: Settings → Login & security → Programs.'
    );
    const { status, body } = await callWithBody('GET', '/api/search');
    expect(status).toBe(403);
    expect(body.detail).toBe(KEY_REACH_REFUSAL);
    expect(toolRefusalProblem({ code: 'person_only', error: KEY_REACH_REFUSAL }).detail).toBe(
      KEY_REACH_REFUSAL
    );
  });
});

describe('what a peer is told', () => {
  it('is refused with no advice to widen a reach nobody can widen', () => {
    install();
    expect(mcpSeatScopeOf({ peer: 'local-token' })!.refusal('audit.running_chats', {})).toEqual({
      error: 'Only the person can open this.',
      code: 'person_only',
    });
  });
});

describe('the reader a seat-bound call reads chats as', () => {
  it('reads only the chats seated under it, whatever their class', () => {
    install();
    const reader = readerFor({}, { seatScope: scope() });
    expect(reader.kind).toBe('seat');
    expect(readableSessionIds(reader, [OWN_CHAT, OTHER_CHAT])).toEqual(new Set([OWN_CHAT]));
    expect(canReadSession(reader, 'space')).toBe(false);
  });
});

describe('a chat capability on every door', () => {
  const ran: string[] = [];
  const capability = (id: `${string}.${string}`) =>
    defineCapability({
      id,
      title: id,
      description: 'A test chat read.',
      tier: 'observe',
      area: null,
      areaNote: 'a test',
      input: z.object({ sessionId: z.string().optional() }),
      output: z.unknown(),
      surfaces: {},
      invoke: async () => void ran.push(id),
    });
  const registry = composeRegistry(
    [
      {
        name: 'audit',
        capabilities: [capability('audit.transcript_read'), capability('audit.running_chats')],
      },
      { name: 'rooms', capabilities: [capability('rooms.read_history')] },
    ],
    { logger: noopLogger }
  );

  it('reads its own chat, answers any other as missing, and refuses a person-only one', async () => {
    install();
    const seat = { seatScope: scope() };
    await registry.invoke('audit.transcript_read', { sessionId: OWN_CHAT }, seat);
    await expect(
      registry.invoke('audit.transcript_read', { sessionId: OTHER_CHAT }, seat)
    ).rejects.toMatchObject({ payload: { code: 'NOT_FOUND' } });
    await expect(registry.invoke('audit.running_chats', {}, seat)).rejects.toMatchObject({
      payload: { code: 'person_only', error: KEY_REACH_REFUSAL },
    });
    // Without a seat scope (the person, a key with all reach), nothing here holds it.
    await registry.invoke('audit.running_chats', {}, {});
    expect(ran).toEqual(['audit.transcript_read', 'audit.running_chats']);
  });

  it('holds a person-only domain to a seat-bound key, and leaves the person and a live agent alone', async () => {
    install();
    ran.length = 0;
    await expect(
      registry.invoke('rooms.read_history', {}, { seatScope: scope() })
    ).rejects.toMatchObject({ payload: { code: 'person_only' } });
    await registry.invoke('rooms.read_history', {}, {});
    await registry.invoke(
      'rooms.read_history',
      {},
      {
        identity: { agentId: 'agent-1', agentPath: '/agents/a', displayName: 'A' } as never,
        agentIdentityPresented: true,
      }
    );
    expect(ran).toEqual(['rooms.read_history', 'rooms.read_history']);
  });
});
