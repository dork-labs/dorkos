/**
 * A key and the files on this computer (spec `send-to-an-agent` §8.7,
 * DOR-5325): which keys have them, and what one without is refused, on a
 * hand-written route and on every door that runs a tool.
 */
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import type { ApiEnv } from '../../../http/api-chain.js';
import { programReachGate } from '../../../middleware/program-reach-gate.js';
import { toolRefusalProblem } from '../../../routes/capability-refusals.js';
import { composeCapabilityRegistryForDocs } from '../../../services/core/self-description/dorkos-registry.js';
import { assertCallerProofs } from '../../../services/core/capabilities/trusted-caller.js';
import { fileCapabilityRefusal, filesRefusal } from '../file-doors.js';
import { invokeKeyWritesOf, keyWritesOf } from '../key-writes.js';
import { installProgramReach } from '../program-reach.js';
import { installPrograms, keyUser } from './program-fixture.js';

const levelJson = (name: keyof typeof PROGRAM_LEVELS) => JSON.stringify(PROGRAM_LEVELS[name]);
const LIVE = { agentPath: '/made-up', displayName: 'Made up', createdAt: '2026-01-01T00:00:00Z' };
const ELSEWHERE = { 'x-forwarded-for': '203.0.113.9' };

const install = (savedKeyId?: string) =>
  installPrograms(
    [
      { id: 'on', row: { reach: 'all', files: true } },
      { id: 'off', row: { reach: 'all', files: false, levelJson: levelJson('Act') } },
      { id: 'unasked', row: { reach: 'all' } },
      { id: 'full', row: { reach: 'all', files: false, levelJson: levelJson('Full autonomy') } },
      { id: 'own', row: { reach: 'own', files: false } },
      { id: 'own-full', row: { reach: 'own', levelJson: levelJson('Full autonomy') } },
      { id: 'unreadable', row: { reach: 'all', levelJson: '{"asks":"never"}' } },
    ],
    [],
    savedKeyId
  );
beforeEach(() => void install());
afterEach(() => installProgramReach(null));

/** One request through the gate; its status and, when refused, its sentence. */
async function call(
  caller: { user?: unknown; agentIdentity?: unknown },
  door: string,
  { headers = {}, body }: { headers?: Record<string, string>; body?: unknown } = {}
): Promise<[number, string?]> {
  const [method, at] = door.split(' ') as [string, string];
  const app = new Hono<ApiEnv>();
  app.use(async (c, next) => {
    if (caller.user) c.set('user', caller.user as never);
    if (caller.agentIdentity) c.set('agentIdentity', caller.agentIdentity as never);
    if (body !== undefined) c.set('body', body as never);
    await next();
  });
  app.use(programReachGate);
  app.all('*', (c) => c.json({}));
  const socket = { remoteAddress: '127.0.0.1' };
  const incoming = { headers: { host: 'localhost', ...headers }, socket, method };
  const res = await app.request(at, { method }, { incoming });
  // A HEAD's refusal has no body.
  const text = await res.text();
  const { detail } = (text && res.status !== 200 ? JSON.parse(text) : {}) as { detail?: string };
  return [res.status, ...(detail === undefined ? [] : [detail])] as [number, string?];
}

const READ = 'GET /api/files/content';
const OPEN = [200];
const HELD = (hold: 'all' | 'own') => [403, filesRefusal('files', hold).error];

describe('a route that reads a file', () => {
  it.each([
    ['a key with files on', keyUser('on'), OPEN],
    ['a key with files off', keyUser('off'), HELD('all')],
    ['a key never asked about', keyUser('unasked'), HELD('all')],
    ['a key at Full autonomy', keyUser('full'), OPEN],
    ['a key set to its own chats', keyUser('own'), HELD('own')],
    ['one at Full autonomy too', keyUser('own-full'), HELD('own')],
    ['a key whose level can’t be read', keyUser('unreadable'), HELD('all')],
    ['a key with no row', keyUser('unknown'), HELD('own')],
    ['a key with no record id', { userId: 'owner-1', credential: 'api-key' }, HELD('own')],
    ['the signed-in person', { userId: 'owner-1', credential: 'cookie' }, OPEN],
    ['a caller with no sign-in', undefined, OPEN],
  ])('answers %s', async (_who, user, want) => {
    expect(await call({ user }, READ)).toEqual(want);
    expect((await call({ user }, READ.replace('GET', 'HEAD')))[0]).toBe(want[0]);
  });

  it('leaves a live agent alone, and the command line’s saved key at this computer', async () => {
    expect(await call({ user: keyUser('off'), agentIdentity: LIVE }, READ)).toEqual(OPEN);
    install('unasked');
    expect(await call({ user: keyUser('unasked') }, READ)).toEqual(OPEN);
    expect(await call({ user: keyUser('unasked') }, READ, { headers: ELSEWHERE })).toEqual(
      HELD('all')
    );
  });

  it('follows the owner’s change from the very next call', async () => {
    const db = install();
    const set = (sql: string, id: string) =>
      db.$client.prepare(`UPDATE program_callers SET ${sql} WHERE key_id = ?`).run(id);
    // Full brings files only while the key is at Full.
    set('level_json = NULL', 'full');
    expect(await call({ user: keyUser('full') }, READ)).toEqual(HELD('all'));
    set('files = 0', 'on');
    expect(await call({ user: keyUser('on') }, READ)).toEqual(HELD('all'));
    installProgramReach({
      setting: () => {
        throw new Error('closed');
      },
      seated: () => new Set(),
      savedKeyId: () => undefined,
    });
    expect((await call({ user: keyUser('on') }, READ))[0]).toBe(403);
  });
});

const registry = composeCapabilityRegistryForDocs();

/** What a key is told by a tool, on `/mcp` and on `/invoke` and its own path. */
async function toolSays(keyId: string, id: string, input: unknown) {
  const caller = { user: keyUser(keyId) };
  const rules = [keyWritesOf(caller), await invokeKeyWritesOf(caller, () => true)];
  const said = rules.map((keyWrites) => {
    try {
      assertCallerProofs(id, registry.get(id)!, { keyWrites }, input);
      return undefined;
    } catch (err) {
      return (err as { payload: { code: string; error: string } }).payload;
    }
  });
  expect(said[0]).toEqual(said[1]);
  return said[0];
}

describe('a tool that reads files or takes a folder', () => {
  it.each([
    ['files.read', {}, 'files'],
    ['mesh.discover_agents', { roots: ['/made-up'] }, 'files'],
    ['mesh.register_folder', { path: '/made-up' }, 'add-agent'],
    ['agents.create_agent', { name: 'Scout', directory: '/made-up' }, 'add-agent'],
    ['agents.create_agent', { name: 'Scout', template: './made-up' }, 'add-agent'],
    ['marketplace.install', { name: '/made-up' }, 'files'],
    ['config.update', { server: { cwd: '/made-up' } }, 'default-folder'],
    ['operator.config_patch', { patch: { server: { cwd: null } } }, 'default-folder'],
  ] as const)('is refused to a key without files: %s', async (tool, input, ask) => {
    const id = tool === 'files.read' ? firstOf('files') : tool;
    expect(await toolSays('off', id, input)).toEqual(filesRefusal(ask, 'all'));
    expect(await toolSays('own-full', id, input)).toEqual(filesRefusal(ask, 'own'));
    expect((await toolSays('full', id, input))?.code).not.toBe('key_no_files');
    // Over HTTP the sentence arrives whole, as a refusal and not an error.
    const refused = filesRefusal(ask, 'own');
    expect(toolRefusalProblem(refused)).toMatchObject({ code: 'forbidden', detail: refused.error });
  });

  it.each([
    ['agents.create_agent', { name: 'Scout' }],
    ['marketplace.install', { name: 'made-up-package' }],
    ['config.update', { ui: { theme: 'dark' } }],
    ['operator.config_patch', { patch: { server: { port: 4242 } } }],
  ])('stays open when no folder is named: %s', async (id, input) => {
    for (const key of ['off', 'own-full']) {
      expect((await toolSays(key, id, input))?.code, key).not.toBe('key_no_files');
    }
  });

  it('is refused when nobody stated its answer and the call names a path', () => {
    const id = 'invented.look';
    expect(fileCapabilityRefusal('all', id, { projectDir: '/made-up' })).toEqual(
      filesRefusal('files', 'all')
    );
    expect(fileCapabilityRefusal('all', id, { query: 'made up' })).toBeUndefined();
  });
});

/** Some tool of a whole domain that is held. */
function firstOf(domain: string): string {
  return registry.capabilities.find(
    (c) => c.id.startsWith(`${domain}.`) && c.surfaces.http?.audience !== 'person'
  )!.id;
}
