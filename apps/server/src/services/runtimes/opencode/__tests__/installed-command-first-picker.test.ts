/** First discovery and first Send use the same registered home and installed revision. */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MeshCore } from '@dorkos/mesh';
import type { StreamEvent } from '@dorkos/shared/types';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
// A launch reads agent homes through the agent facts port, wired as boot does.
import '../../../core/agent-identity/__tests__/wire-test-facts.js';
import { registerClaudeCodeFacts } from '../../../../startup/register-claude-code-facts.js';
import {
  claudeCodeFacts,
  setClaudeCodeFacts,
} from '../../../session/resolution/claude-code-facts.js';
import { initBoundary } from '../../../../lib/boundary.js';
import { frontDoorStepUpHarness } from '../../../../routes/__tests__/front-door-step-up-harness.js';
import { capabilityGroup } from '../../../../http/__tests__/capability-group.js';
import {
  runtimeMenuDomains,
  setRuntimeMenuReader,
} from '../../../core/runtime-doors/runtime-menu-capabilities.js';
import { runtimeMenuReader } from '../../../../startup/steps/capability-wiring/runtime-menu-reader.js';
import { sessionLocationStore } from '../../../core/runtime-seam/session-location-store.js';
import { createSessionLocationsRoutes } from '../../../../routes/session-locations.js';
import { createSessionRoutes } from '../../../../routes/sessions.js';
import { setAgentHomeRegistry } from '../../../core/agent-identity/index.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import {
  onDispatchLifecycle,
  resetMessageDispatcher,
} from '../../../session/message-dispatcher.js';
import { MessageQueueStore, setMessageQueueStore } from '../../../session/message-queue-store.js';
import { disposeProjector } from '../../../session/session-state-projector.js';
import {
  OpenCodeInstalledCommandBindings,
  installedCommandReference,
} from '../messaging/installed-command-bindings.js';
import { chatDoorGroup } from '../../../../routes/__tests__/chat-read-routes.js';
import { OpenCodeRuntime } from '../opencode-runtime.js';
import { OpenCodeSessionMap } from '../sessions/session-map.js';
import { COMMAND, installFixture } from './installed-command-package-fixture.js';
import { sessionLocationDomain } from '../../../../services/core/runtime-doors/session-locations/session-location-capability.js';
import { registerWithTestRunIds } from '../../../../__tests__/setup/turn-rules-wiring.js';

let root: string, workspace: string, dorkHome: string, mesh: MeshCore;
let runtime: OpenCodeRuntime;
let id: string | undefined;
const claude = new FakeAgentRuntime('claude-code');

beforeAll(async () => {
  // As boot does, but the agent's OpenCode runtime is a person's choice here, not one
  // held for their yes (DOR-3068): this file is about the command, not that consent.
  registerClaudeCodeFacts();
  setClaudeCodeFacts({ ...claudeCodeFacts(), runtimeUnlessHeld: (manifest) => manifest?.runtime });
  root = await realpath(await mkdtemp(join(tmpdir(), 'oc-first-picker-')));
  workspace = join(root, 'agent');
  dorkHome = join(root, 'dork');
  const home = join(root, 'home');
  await Promise.all([workspace, dorkHome, home].map((dir) => mkdir(dir)));
  vi.stubEnv('DORK_HOME', dorkHome);
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('BETTER_AUTH_SECRET', undefined);
  await initBoundary(root);
});

const harness = frontDoorStepUpHarness(() => {
  const db = harness.db();
  mesh = new MeshCore({ db, defaultScanRoot: root });
  setAgentHomeRegistry({
    isRegisteredHome: (dir) => mesh.listWithPaths().some((agent) => agent.projectPath === dir),
    listRegisteredHomes: () => mesh.listWithPaths().map((agent) => agent.projectPath),
    managedWorkspaceOwner: () => null,
    roomsDir: join(dorkHome, 'rooms'),
  });
  runtime = new OpenCodeRuntime({
    modelDirectory: workspace,
    sessionMap: new OpenCodeSessionMap(db),
    provider: {
      installedCommands: new OpenCodeInstalledCommandBindings(() => root),
      peekClient: () => null,
      getClient: async () => {
        throw new Error('Unexpected native client access');
      },
    },
  });
  runtimeRegistry.setDb(db);
  registerWithTestRunIds(runtimeRegistry, claude);
  registerWithTestRunIds(runtimeRegistry, runtime);
  runtimeRegistry.setDefault('claude-code');
  runtime.setSessionSettings(runtimeRegistry);
  setMessageQueueStore(new MessageQueueStore(db));
  const personBirth = sessionLocationStore(db);
  setRuntimeMenuReader(runtimeMenuReader(() => ({ personBirth, meshCore: mesh })));
  return [
    { path: '/api/sessions', routes: createSessionRoutes({ personBirth, meshCore: mesh }) },
    chatDoorGroup(),
    // Saving a folder and starting a chat are capabilities on the mount (DOR-4978).
    capabilityGroup(sessionLocationDomain, {
      sessionLocationDeps: { store: personBirth, agentPath: (id) => mesh?.getProjectPath(id) },
    }),
    {
      path: '/api/session-locations',
      routes: createSessionLocationsRoutes(),
    },
    // The commands list on the capability mount, reading a person's chat as boot wires it.
    capabilityGroup(runtimeMenuDomains.find((domain) => domain.name === 'commands')!),
  ];
});
afterAll(async () => {
  if (id) disposeProjector(id);
  resetMessageDispatcher();
  setMessageQueueStore(undefined);
  setAgentHomeRegistry(undefined);
  setRuntimeMenuReader(undefined);
  mesh?.close();
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
});

it('lists and dispatches the registered OpenCode agent’s first selected command under a Claude default', async () => {
  const agent = await mesh.registerByPath(workspace, {
    name: 'Greeting agent',
    runtime: 'opencode',
  });
  const [entry] = await installFixture(root, dorkHome, workspace, 1);
  const reference = installedCommandReference(entry!);
  for (const name of [COMMAND, 'report-summary']) {
    const skill = join(workspace, '.agents', 'skills', name);
    await mkdir(skill, { recursive: true });
    await writeFile(
      join(skill, 'SKILL.md'),
      `---\nname: ${name}\ndescription: Draft a summary.\n---\n\nUse plain language.\n`
    );
  }
  const allocation = await harness
    .call('post', '/api/session-locations/chats')
    .send({ kind: 'registered-agent', agentId: agent.id });
  expect(allocation.status).toBe(201);
  const draftId: string = allocation.body.sessionId;
  id = draftId;
  async function rows(query: Record<string, string>) {
    const response = await harness
      .call('get', '/api/commands')
      .query({ sessionId: draftId, ...query });
    expect(response.status).toBe(200);
    return response.body.commands.filter(
      (row: { packageCommandReference?: string }) => row.packageCommandReference
    );
  }
  expect(await rows({})).toEqual([]);
  expect(await rows({ cwd: root })).toEqual([]);
  expect(await rows({ cwd: workspace, runtime: 'claude-code' })).toEqual([]);
  const menu = await harness
    .call('get', '/api/commands')
    .query({ sessionId: draftId, cwd: workspace });
  expect(menu.status).toBe(200);
  const names = menu.body.commands as { fullCommand: string; packageCommandReference?: string }[];
  expect(names.filter((row) => row.fullCommand === '/' + COMMAND)).toEqual([
    expect.objectContaining({ packageCommandReference: reference }),
  ]);
  expect(names.find((row) => row.fullCommand === '/report-summary')).toMatchObject({
    description: 'Draft a summary.',
  });
  expect(names.find((row) => row.fullCommand === '/report-summary')).not.toHaveProperty(
    'packageCommandReference'
  );
  const choices = await rows({ cwd: workspace });
  const selected = choices.find(
    (row: { fullCommand: string }) => row.fullCommand === '/' + COMMAND
  );
  expect(selected).toMatchObject({ packageCommandReference: reference });
  const dispatched = vi
    .spyOn(runtime, 'sendMessage')
    .mockImplementation(async function* (): AsyncGenerator<StreamEvent> {
      yield { type: 'done', data: {} };
    });
  const settled = vi.fn();
  const unsubscribe = onDispatchLifecycle((event) => {
    if (event.phase === 'settled') settled(event);
  });
  try {
    const content = '/' + COMMAND + ' blue ribbon';
    const accepted = await harness
      .call('post', '/api/sessions/' + draftId + '/messages')
      .set('X-Client-Id', 'fixture-owner-window')
      .send({
        content,
        cwd: workspace,
        create: true,
        packageCommand: { kind: 'selected', reference: selected.packageCommandReference },
      });
    expect(accepted.status).toBe(202);
    await vi.waitFor(() =>
      expect(settled).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: draftId, outcome: 'ok' })
      )
    );
    expect(dispatched).toHaveBeenCalledExactlyOnceWith(
      draftId,
      content,
      expect.objectContaining({
        cwd: workspace,
        packageCommand: expect.objectContaining({
          name: COMMAND,
          reference,
          arguments: 'blue ribbon',
          selectedInput: content,
        }),
      })
    );
    expect(claude.sendMessage).not.toHaveBeenCalled();
  } finally {
    unsubscribe();
    dispatched.mockRestore();
  }
}, 15_000);
