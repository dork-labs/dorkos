/**
 * `GET /api/commands` on the capability mount (DOR-4440, ADR 261125-114705
 * amendment 15): a runtime that runs installed package commands lists them
 * only for a person's own chat, in the folder DorkOS knows for it, never for a
 * folder the request names. Through the real owner sign-in, the real mount on
 * the REST path and `/invoke`, and the Send route's own door.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
// A launch reads the rooms folder through the agent facts port, wired as boot does.
import '../../../../services/core/agent-identity/__tests__/wire-test-facts.js';
import { noopLogger } from '@dorkos/shared/logger';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { capabilityGroup } from '../../../../http/__tests__/capability-group.js';
import { initBoundary } from '../../../../lib/boundary.js';
import { createCapabilitiesInvokeRoutes } from '../../../../routes/capabilities-invoke.js';
import { frontDoorStepUpHarness } from '../../../../routes/__tests__/front-door-step-up-harness.js';
import { createSessionLocationsRoutes } from '../../../../routes/session-locations.js';
import { createSessionRoutes } from '../../../../routes/sessions.js';
import { composeRegistry } from '../../../../services/core/capabilities/index.js';
import { configManager } from '../../../../services/core/config-manager.js';
import { runtimeRegistry } from '../../../../services/core/runtime-registry.js';
import {
  runtimeMenuDomains,
  setRuntimeMenuReader,
} from '../../../../services/core/runtime-doors/runtime-menu-capabilities.js';
import { chatDoorGroup } from '../../../../routes/__tests__/chat-read-routes.js';
import { sessionLocationStore } from '../../../../services/core/runtime-seam/session-location-store.js';
import {
  MessageQueueStore,
  setMessageQueueStore,
} from '../../../../services/session/message-queue-store.js';
import { sessionLocationDomain } from '../../../../services/core/runtime-doors/session-locations/session-location-capability.js';
import { commandScopeCallerOfAsker, runtimeMenuReader } from '../runtime-menu-reader.js';

let root: string;
let cwd: string;
let elsewhere: string;
const runtime = new FakeAgentRuntime('opencode');
// A runtime that runs installed package commands, with the folder it recorded for a chat.
const recorded = new Map<string, string>();
const resolvePackageCommand = vi.fn(
  async (_folder: string | undefined, _name: string): Promise<string | undefined> => undefined
);
Object.assign(runtime, { resolvePackageCommand, getSessionCwd: (id: string) => recorded.get(id) });

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'commands-person-scope-')));
  cwd = join(root, 'project');
  elsewhere = join(root, 'elsewhere');
  const home = join(root, 'home');
  const dorkHome = join(root, 'dork-home');
  await Promise.all([cwd, elsewhere, home, dorkHome].map((dir) => mkdir(dir, { mode: 0o700 })));
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('DORK_HOME', dorkHome);
  vi.stubEnv('BETTER_AUTH_SECRET', undefined);
  await initBoundary(root);
});

const harness = frontDoorStepUpHarness(() => {
  const db = harness.db();
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(runtime);
  runtimeRegistry.setDefault('opencode');
  setMessageQueueStore(new MessageQueueStore(db));
  const people = sessionLocationStore(db);
  setRuntimeMenuReader(runtimeMenuReader(() => ({ personBirth: people })));
  const commands = runtimeMenuDomains.find((domain) => domain.name === 'commands')!;
  const registry = composeRegistry([commands], { logger: noopLogger });
  return [
    // Saving a folder and starting a chat are capabilities on the mount (DOR-4978).
    capabilityGroup(sessionLocationDomain, { sessionLocationDeps: { store: people } }),
    { path: '/api/session-locations', routes: createSessionLocationsRoutes() },
    { path: '/api/sessions', routes: createSessionRoutes({ personBirth: people }) },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    capabilityGroup(commands),
    // Last, so `/invoke` above still runs the commands list.
    chatDoorGroup(),
  ];
});

afterAll(async () => {
  setRuntimeMenuReader(undefined);
  setMessageQueueStore(undefined);
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

beforeEach(() => {
  configManager.set('auth', { enabled: true });
  runtime.getCommands.mockClear();
});

/** The folder the runtime was last asked to list commands for. */
function listedFolder(): string | undefined {
  expect(runtime.getCommands).toHaveBeenCalledTimes(1);
  return runtime.getCommands.mock.calls[0]![1];
}

/** A person's own chat in a saved folder, with no runtime yet. */
async function ownChat(): Promise<string> {
  const location = await harness.call('post', '/api/session-locations').send({ cwd });
  // The saved folder is made once and reused after.
  expect([200, 201]).toContain(location.status);
  const chat = await harness
    .call('post', `/api/session-locations/${location.body.id}/chats`)
    .send({});
  expect(chat.status).toBe(201);
  return chat.body.sessionId as string;
}

/** A chat that already has its runtime, in the folder the runtime recorded. */
async function boundChat(): Promise<string> {
  const id = randomUUID();
  await runtimeRegistry.persistSessionRuntime(id, 'opencode', { kind: 'interactive' }, cwd);
  recorded.set(id, cwd);
  return id;
}

const list = (id: string, query = '') =>
  harness.call('get', `/api/commands?sessionId=${id}&runtime=opencode${query}`);

it('lists a person’s own chat’s installed commands for its known folder, never one the query names', async () => {
  const id = await ownChat();
  expect((await list(id)).status).toBe(200);
  expect(listedFolder()).toBe(cwd);
  runtime.getCommands.mockClear();
  // A chat with no runtime yet whose query names another folder answers as its first Send would.
  const other = await list(id, `&cwd=${encodeURIComponent(elsewhere)}`);
  expect(other.status).toBe(404);
  expect(other.body.code).toBe('session_not_found');
  expect(runtime.getCommands).not.toHaveBeenCalled();
});

it('refuses a chat with no runtime yet as its first Send does: cross-site, another origin, another person', async () => {
  const id = await ownChat();
  const crossSite = await list(id).set('Sec-Fetch-Site', 'cross-site');
  expect(crossSite.status).toBe(403);
  expect(crossSite.body.code).toBe('person_only');
  // No `Sec-Fetch-Site` and an untrusted `Origin`: never a pass on the first answer alone.
  const untrusted = await list(id).set('Origin', 'http://localhost:5173');
  expect(untrusted.status).toBe(403);
  // A chat nobody allocated to this person has no person's folder: the list without one.
  const strangers = await list(randomUUID());
  expect(strangers.status).toBe(200);
  expect(listedFolder()).toBeUndefined();
});

it('gives anyone but the person the list without installed commands on a chat that has a runtime', async () => {
  const id = await boundChat();
  expect((await list(id)).status).toBe(200);
  expect(listedFolder()).toBe(cwd);
  for (const headers of [
    { 'Sec-Fetch-Site': 'cross-site' },
    { 'x-dorkos-approval': 'made-up-approval-token' },
  ]) {
    runtime.getCommands.mockClear();
    const res = await list(id).set(headers);
    expect(res.status).toBe(200);
    expect(listedFolder()).toBeUndefined();
  }
});

it('pins the REST path against /invoke with login off, an owner and no cookie (Security M4)', async () => {
  const id = await boundChat();
  configManager.set('auth', { enabled: false });
  // A read asks for no session, so the REST path counts the person at this computer.
  const rest = await list(id).set('Cookie', '');
  expect(rest.status).toBe(200);
  expect(listedFolder()).toBe(cwd);
  runtime.getCommands.mockClear();
  // `/invoke` is a POST: once an owner exists it asks for their session, so no installed commands.
  const invoked = await harness
    .call('post', '/api/capabilities/commands.list/invoke')
    .set('Cookie', '')
    .send({ sessionId: id, runtime: 'opencode' });
  expect(invoked.status).toBe(200);
  expect(listedFolder()).toBeUndefined();
});

it('refuses a picked installed command at Send for a caller that does not clear the agent bar (Security M1)', async () => {
  // A chat with a runtime: the person-chat bar does not run, so only the Send door decides.
  const id = await boundChat();
  // The command is installed in the chat's folder, so only who is asking can refuse it.
  const reference = 'a'.repeat(64);
  resolvePackageCommand.mockImplementation(async (folder, name) =>
    folder === cwd && name === 'northwind-hello' ? reference : undefined
  );
  const res = await harness
    .call('post', `/api/sessions/${id}/messages`)
    .set('x-dorkos-approval', 'made-up-approval-token')
    .send({
      content: '/northwind-hello',
      cwd,
      packageCommand: { kind: 'selected', reference },
    });
  expect(res.body.code).toBe('package_command_unavailable');
});

it('reads the mount’s facts as exactly true, and gives no caller off HTTP (Security M3)', () => {
  // MCP, in-session and in-process calls carry no request facts: no scope, no installed commands.
  expect(commandScopeCallerOfAsker({})).toBeUndefined();
  const person = { kind: 'person', accountId: null } as const;
  const request = (over: Record<string, unknown>) =>
    ({ clearsAgentBar: true, markedCrossSite: false, trustedOrigin: true, ...over }) as never;
  const passes = commandScopeCallerOfAsker({ request: request({}), caller: person })!;
  expect(passes.clearsAgentBar).toBe(true);
  expect(passes.firstSendBar()).toBe('pass');
  // No account yet: the store's own no-account key, so the person's own chat is found.
  expect(passes.ownerKey()).toBe('local');
  expect(
    commandScopeCallerOfAsker({
      request: request({ markedCrossSite: undefined }),
      caller: person,
    })!.firstSendBar()
  ).toBe('cross_site');
  expect(
    commandScopeCallerOfAsker({
      request: request({ trustedOrigin: undefined }),
      caller: person,
    })!.firstSendBar()
  ).toBe('untrusted_origin');
  // A program, or no caller the door could name, never clears the bar here.
  const program = { kind: 'program', accountId: 'acct', keyId: 'key' } as const;
  expect(commandScopeCallerOfAsker({ request: request({}), caller: program })!.clearsAgentBar).toBe(
    false
  );
  expect(commandScopeCallerOfAsker({ request: request({}) })!.clearsAgentBar).toBe(false);
});
