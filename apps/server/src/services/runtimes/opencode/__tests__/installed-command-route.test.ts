/** The authenticated message route drives a real OpenCodeRuntime and a scripted SDK transport. */
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createOpencodeClient } from '@opencode-ai/sdk';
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
import { createSessionRoutes } from '../../../../routes/sessions.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import {
  onDispatchLifecycle,
  resetMessageDispatcher,
} from '../../../session/message-dispatcher.js';
import {
  MessageQueueStore,
  getMessageQueueStore,
  setMessageQueueStore,
} from '../../../session/message-queue-store.js';
import { disposeProjector, peekProjector } from '../../../session/session-state-projector.js';
import {
  OpenCodeInstalledCommandBindings,
  installedCommandAlias,
  installedCommandReference,
} from '../messaging/installed-command-bindings.js';
import { OpenCodeRuntime } from '../opencode-runtime.js';
import { OpenCodeSessionMap } from '../sessions/session-map.js';
import {
  assistantMessage,
  opencodeSimpleTurn,
  permissionAsked,
  permissionRequest,
  sessionIdle,
} from './opencode-sse-fixtures.js';
import { COMMAND, installFixture } from './installed-command-package-fixture.js';
import { scriptedSidecar } from './tool-turn/sidecar.js';

const sessionId = randomUUID();
let root: string, workspace: string, dorkHome: string;
let runtime: OpenCodeRuntime;
let sidecar: ReturnType<typeof scriptedSidecar>;
const posted =
  vi.fn<
    (request: Request, body: { command: string; arguments: string; messageID: string }) => void
  >();
let releaseAnswer!: () => void;
const answer = new Promise<void>((resolve) => {
  releaseAnswer = resolve;
});

beforeAll(async () => {
  // As boot does, but the agent's OpenCode runtime is a person's choice here, not one
  // held for their yes (DOR-3068): this file is about the command, not that consent.
  registerClaudeCodeFacts();
  setClaudeCodeFacts({ ...claudeCodeFacts(), runtimeUnlessHeld: (manifest) => manifest?.runtime });
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'oc-message-route-')));
  workspace = path.join(root, 'workspace');
  dorkHome = path.join(root, 'dork');
  const home = path.join(root, 'home');
  await Promise.all([workspace, dorkHome, home].map((dir) => mkdir(dir)));
  vi.stubEnv('DORK_HOME', dorkHome);
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('BETTER_AUTH_SECRET', undefined);
  await initBoundary(root);
});

const harness = frontDoorStepUpHarness(() => {
  const db = harness.db();
  const binding = new OpenCodeInstalledCommandBindings(() => root);
  type Publication = Awaited<ReturnType<typeof binding.publish>>;
  let wanted: Publication | undefined;
  let active: Publication | undefined;
  sidecar = scriptedSidecar(workspace);
  const sdk = createOpencodeClient({
    baseUrl: 'http://opencode.example.test',
    fetch: async (request) => {
      const body = await request.json();
      posted(request, body);
      await answer;
      const nativeId = request.url.split('/session/')[1]!.split('/')[0]!;
      return Response.json({
        info: { ...assistantMessage(nativeId), parentID: body.messageID },
        parts: [],
      });
    },
  });
  Object.assign(sidecar.client.session, {
    command: sdk.session.command.bind(sdk.session),
    status: async () => ({ data: {} }),
  });
  Object.assign(sidecar.client, {
    instance: {
      dispose: async () => {
        active = wanted;
        return { data: true };
      },
    },
    command: {
      list: async () => ({
        data: (active?.entries ?? []).map((entry) => ({
          name: installedCommandAlias(entry),
          template: entry.template,
          description: entry.description,
          agent: null,
          model: null,
          subtask: null,
        })),
      }),
    },
  });
  runtime = new OpenCodeRuntime({
    modelDirectory: workspace,
    sessionMap: new OpenCodeSessionMap(db),
    provider: {
      getClient: async () => sidecar.sdk,
      peekClient: () => sidecar.sdk,
      installedCommands: {
        bindMessage: binding.bindMessage.bind(binding),
        publish: async (directory) => {
          const published = await binding.publish(directory);
          wanted = published;
          return {
            ...published,
            registration: async () =>
              active?.generation === published.generation
                ? {
                    generation: published.generation,
                    registrationId: 'fixture',
                    accepted: published.entries.map(installedCommandAlias),
                    refused: [],
                  }
                : undefined,
          };
        },
      },
    },
  });
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(runtime);
  runtimeRegistry.setDefault('opencode');
  runtime.setSessionSettings(runtimeRegistry);
  setMessageQueueStore(new MessageQueueStore(db));
  return [{ path: '/api/sessions', routes: createSessionRoutes() }];
});

afterAll(async () => {
  releaseAnswer();
  if (runtime) await runtime.interruptQuery(sessionId);
  sidecar?.end();
  resetMessageDispatcher();
  setMessageQueueStore(undefined);
  disposeProjector(sessionId);
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
});

function post(
  content: string,
  extra: Record<string, unknown> = {},
  as: Record<string, string> = {}
) {
  return harness
    .call('post', '/api/sessions/' + sessionId + '/messages')
    .set('X-Client-Id', 'fixture-owner-window')
    .set(as)
    .send({ content, cwd: workspace, ...extra });
}

it('routes a typed installed command to the native endpoint, answers its approval while HTTP is pending, and keeps queued revision identity', async () => {
  const [first] = await installFixture(root, dorkHome, workspace, 1);
  const reference = installedCommandReference(first!);
  const settled = vi.fn();
  const unsubscribe = onDispatchLifecycle((event) => {
    if (event.phase === 'settled') settled(event);
  });
  try {
    await runtimeRegistry.persistSessionRuntime(
      sessionId,
      'opencode',
      { kind: 'interactive' },
      workspace
    );
    await runtime.updateSession(sessionId, { permissionMode: 'default' });
    runtime.ensureSession(sessionId, { cwd: workspace, permissionMode: 'default' });
    const initial = await post('/' + COMMAND + ' blue ribbon', {
      create: true,
      runtime: 'opencode',
    });
    expect(initial.status).toBe(202);
    await vi.waitFor(() => expect(posted).toHaveBeenCalledTimes(1));
    const [request, body] = posted.mock.calls[0]!;
    const nativeId = (await sidecar.client.session.create.mock.results[0]!.value).data.id;
    expect(request.method).toBe('POST');
    expect(new URL(request.url).pathname).toBe('/session/' + nativeId + '/command');
    expect(new URL(request.url).searchParams.get('directory')).toBe(workspace);
    expect(body).toMatchObject({
      command: installedCommandAlias(first!),
      arguments: 'blue ribbon',
      messageID: expect.stringMatching(/^msg_/),
    });
    expect(sidecar.client.session.promptAsync).not.toHaveBeenCalled();
    sidecar.emit(
      permissionAsked(
        permissionRequest(nativeId, {
          permission: 'edit',
          patterns: ['greeting.txt'],
          metadata: { filepath: path.join(workspace, 'greeting.txt') },
        })
      )
    );
    await vi.waitFor(() =>
      expect(peekProjector(sessionId)?.getPendingInteractions()).toEqual([
        expect.objectContaining({ id: 'per_0001', toolName: 'edit' }),
      ])
    );
    expect(sidecar.client.postSessionIdPermissionsPermissionId).not.toHaveBeenCalled();
    const approved = await harness
      .call('post', '/api/sessions/' + sessionId + '/answers')
      .send({ kind: 'approve', toolCallId: 'per_0001' });
    expect(approved.status).toBe(200);
    await vi.waitFor(() =>
      expect(sidecar.client.postSessionIdPermissionsPermissionId).toHaveBeenCalledExactlyOnceWith({
        path: { id: nativeId, permissionID: 'per_0001' },
        body: { response: 'once' },
      })
    );

    // Typed, not picked: the server saves that the person typed it with the waiting row.
    const queued = await post('/' + COMMAND + ' green ribbon');
    expect(queued.status).toBe(202);
    expect(getMessageQueueStore()?.get(queued.body.messageId)?.packageCommand).toEqual({
      reference,
      name: COMMAND,
    });
    await installFixture(root, dorkHome, workspace, 2);
    const stale = await post('/' + COMMAND, { packageCommand: { kind: 'selected', reference } });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('package_command_unavailable');
    // No caller but the person may name one, typed or picked: refused, and nothing is sent.
    for (const packageCommand of [{ kind: 'typed' }, { kind: 'selected', reference }]) {
      const agent = await post('/' + COMMAND, { packageCommand }, { 'x-dorkos-agent': 'ana' });
      expect(agent.status).toBeGreaterThanOrEqual(400);
    }
    for (const event of opencodeSimpleTurn(nativeId, 'Greeting delivered')) sidecar.emit(event);
    await vi.waitFor(() =>
      expect(settled).toHaveBeenCalledWith(
        expect.objectContaining({
          messageId: queued.body.messageId,
          outcome: 'failed',
          reason: 'package-command-unavailable',
        })
      )
    );
    expect(settled.mock.calls.filter(([e]) => e.messageId === initial.body.messageId)).toHaveLength(
      1
    );
    expect(posted).toHaveBeenCalledTimes(1);

    const plain = await post('/unregistered-note ordinary words');
    expect(plain.status).toBe(202);
    await vi.waitFor(() => expect(sidecar.client.session.promptAsync).toHaveBeenCalledTimes(1));
    expect(sidecar.client.session.promptAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          parts: expect.arrayContaining([
            { type: 'text', text: '/unregistered-note ordinary words' },
          ]),
        }),
      })
    );
    sidecar.emit(sessionIdle(nativeId));
    await vi.waitFor(() =>
      expect(settled).toHaveBeenCalledWith(
        expect.objectContaining({ messageId: plain.body.messageId })
      )
    );
    expect(posted).toHaveBeenCalledTimes(1);
  } finally {
    releaseAnswer();
    unsubscribe();
  }
}, 15_000);
