/** The authenticated message route drives a real OpenCodeRuntime and a scripted SDK transport. */
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { Message as NativeMessage } from '@opencode-ai/sdk';
import { createDb } from '@dorkos/db';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
// A launch reads agent homes through the agent facts port, wired as boot does.
import '../../../core/agent-identity/__tests__/wire-test-facts.js';
import { registerClaudeCodeFacts } from '../../../../startup/register-claude-code-facts.js';
import {
  claudeCodeFacts,
  setClaudeCodeFacts,
} from '../../../session/resolution/claude-code-facts.js';
import { frontDoorStepUpHarness } from '../../../../routes/__tests__/front-door-step-up-harness.js';
import { chatDoorGroup } from '../../../../routes/__tests__/chat-read-routes.js';
import { createSessionRoutes } from '../../../../routes/sessions.js';
import uploads from '../../../../routes/uploads.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { sessionLocationStore } from '../../../core/runtime-seam/session-location-store.js';
import {
  onDispatchLifecycle,
  resetMessageDispatcher,
} from '../../../session/message-dispatcher.js';
import {
  MessageQueueStore,
  getMessageQueueStore,
  setMessageQueueStore,
  toQueuedMessage,
} from '../../../session/message-queue-store.js';
import { disposeProjector, peekProjector } from '../../../session/session-state-projector.js';
import {
  installedCommandAlias,
  installedCommandReference,
} from '../messaging/installed-command-bindings.js';
import {
  readOpenCodePackageCommands,
  type OpenCodePackageCommand,
} from '../messaging/package-command-catalog.js';
import { OpenCodeRuntime } from '../opencode-runtime.js';
import { OpenCodeSessionMap } from '../sessions/session-map.js';
import type { OpenCodeClientProvider } from '../sessions/session-mapper.js';
import {
  assistantMessage,
  messageUpdated,
  opencodeSimpleTurn,
  permissionAsked,
  permissionRequest,
  sessionIdle,
  userMessage,
} from './opencode-sse-fixtures.js';
import {
  COMMAND,
  expectPrivateCommandInput,
  installFixture,
  uploadCommandFixture,
} from './installed-command-package-fixture.js';
import {
  expectSingleDraftReplacement,
  installedCommandWorkspace,
  scriptedInstalledCommandSidecar,
} from './installed-command-sidecar-fixture.js';
import { registerWithTestRunIds } from '../../../../__tests__/setup/turn-rules-wiring.js';

let sessionId: string;
let root: string, workspace: string, dorkHome: string;
let runtime: OpenCodeRuntime;
let first: OpenCodePackageCommand;
let provider: OpenCodeClientProvider;
let sidecar: ReturnType<typeof scriptedInstalledCommandSidecar>['sidecar'];
let nativeHistory: NativeMessage | undefined;
let nativeReplyStatus: number;
const preparedAtPost: { content: string; reference: string }[] = [];
const posted =
  vi.fn<
    (request: Request, body: { command: string; arguments: string; messageID: string }) => void
  >();
let releaseAnswer!: () => void;
let answer: Promise<void>;

beforeAll(async () => {
  // As boot does, but the agent's OpenCode runtime is a person's choice here, not one
  // held for their yes (DOR-3068): this file is about the command, not that consent.
  registerClaudeCodeFacts();
  setClaudeCodeFacts({ ...claudeCodeFacts(), runtimeUnlessHeld: (manifest) => manifest?.runtime });
  ({ root, workspace, dorkHome } = await installedCommandWorkspace());
});

const harness = frontDoorStepUpHarness(() => {
  const db = harness.db();
  ({ sidecar, provider } = scriptedInstalledCommandSidecar(root, workspace, async (request) => {
    if (request.method === 'GET') {
      return nativeHistory
        ? Response.json({ info: nativeHistory, parts: [] })
        : Response.json({ name: 'NotFoundError' }, { status: 404 });
    }
    const body = await request.json();
    const input = db.$client
      .prepare('SELECT content, reference FROM opencode_command_inputs WHERE oc_message_id = ?')
      .get(body.messageID) as { content: string; reference: string } | undefined;
    if (input) preparedAtPost.push(input);
    posted(request, body);
    await answer;
    if (nativeReplyStatus !== 200)
      return Response.json({ name: 'NotFoundError' }, { status: nativeReplyStatus });
    const nativeId = request.url.split('/session/')[1]!.split('/')[0]!;
    return Response.json({
      info: { ...assistantMessage(nativeId), parentID: body.messageID },
      parts: [],
    });
  }));
  runtime = new OpenCodeRuntime({
    modelDirectory: workspace,
    sessionMap: new OpenCodeSessionMap(db),
    provider,
  });
  runtimeRegistry.setDb(db);
  registerWithTestRunIds(runtimeRegistry, runtime);
  runtimeRegistry.setDefault('opencode');
  runtime.setSessionSettings(runtimeRegistry);
  setMessageQueueStore(new MessageQueueStore(db));
  return [
    {
      path: '/api/sessions',
      routes: createSessionRoutes({ personBirth: sessionLocationStore(db) }),
    },
    chatDoorGroup(),
    { path: '/api/uploads', routes: uploads },
  ];
});

beforeAll(async () => {
  first = (await installFixture(root, dorkHome, workspace, 1))[0]!;
});

beforeEach(async () => {
  sessionId = randomUUID();
  posted.mockClear();
  preparedAtPost.length = 0;
  nativeHistory = undefined;
  nativeReplyStatus = 200;
  answer = new Promise<void>((resolve) => {
    releaseAnswer = resolve;
  });
  await runtimeRegistry.persistSessionRuntime(
    sessionId,
    'opencode',
    { kind: 'interactive' },
    workspace
  );
  await runtime.updateSession(sessionId, { permissionMode: 'default' });
  runtime.ensureSession(sessionId, { cwd: workspace, permissionMode: 'default' });
});

afterEach(async () => {
  releaseAnswer();
  if (runtime) await runtime.interruptQuery(sessionId);
  disposeProjector(sessionId);
});

afterAll(async () => {
  sidecar?.end();
  resetMessageDispatcher();
  setMessageQueueStore(undefined);
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
});

function post(content: string, extra: object = {}, as: Record<string, string> = {}) {
  return harness
    .call('post', '/api/sessions/' + sessionId + '/messages')
    .set('X-Client-Id', 'fixture-owner-window')
    .set(as)
    .send({ content, cwd: workspace, ...extra });
}

it('routes a typed installed command to the native endpoint, answers its approval while HTTP is pending, and keeps queued revision identity', async () => {
  const reference = installedCommandReference(first);
  const settled = vi.fn();
  const unsubscribe = onDispatchLifecycle((event) => {
    if (event.phase === 'settled') settled(event);
  });
  try {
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
      command: installedCommandAlias(first),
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
    const picked = await post('/' + COMMAND + ' pink ribbon', {
      packageCommand: { kind: 'selected', reference },
    });
    expect(picked.status).toBe(202);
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
    expect(preparedAtPost).toEqual([]);
    await vi.waitFor(() =>
      expect(getMessageQueueStore()?.get(picked.body.messageId)).toMatchObject({
        restored: true,
        content: '/' + COMMAND + ' pink ribbon',
        packageCommand: { reference, explicitlySelected: true },
      })
    );
    expect(getMessageQueueStore()?.get(queued.body.messageId)).toBeUndefined();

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

it('reopens the original picked input only against its exact native user message', async () => {
  const entry = (await readOpenCodePackageCommands(workspace)).find(({ name }) => name === COMMAND);
  const reference = installedCommandReference(entry!);
  const content = '/' + COMMAND + '  blue ribbon';
  const attachment = await uploadCommandFixture(harness, workspace);
  const sent = post(content, {
    create: true,
    packageCommand: {
      kind: 'selected',
      reference,
      attachments: [{ filename: attachment.filename }],
    },
    seedContext: 'Background for this turn only',
  }).then((response) => response);
  await vi.waitFor(() => expect(posted).toHaveBeenCalledTimes(1));
  expect(preparedAtPost).toEqual([{ content, reference }]);

  const [request, { messageID }] = posted.mock.lastCall!;
  const nativeId = request.url.split('/session/')[1]!.split('/')[0]!;
  const reopened = createDb(harness.db().$client.name);
  try {
    await expect(runtime.readAcceptedCommandInput(workspace, sessionId, messageID)).rejects.toThrow(
      'Could not confirm the OpenCode command message.'
    );
    releaseAnswer();
    sidecar.emit(messageUpdated(userMessage(nativeId, messageID)));
    for (const event of opencodeSimpleTurn(nativeId, 'Greeting delivered')) sidecar.emit(event);
    const response = await sent;
    expect(response.status, JSON.stringify(response.body)).toBe(202);
    const freshRuntime = new OpenCodeRuntime({
      modelDirectory: workspace,
      sessionMap: new OpenCodeSessionMap(reopened),
      provider,
    });
    const read = () => freshRuntime.readAcceptedCommandInput(workspace, sessionId, messageID);
    for (const absent of [
      undefined,
      assistantMessage(nativeId, { id: messageID }),
      userMessage('ses_other', messageID),
      userMessage(nativeId, 'msg_other'),
    ]) {
      nativeHistory = absent;
      await expect(read()).rejects.toThrow('Could not confirm the OpenCode command message.');
    }
    nativeHistory = userMessage(nativeId, messageID);
    const recovered = { content, name: COMMAND, reference, attachments: [attachment] };
    expect(await read()).toEqual(recovered);
    const historyPath = '/api/sessions/' + sessionId + '/messages';
    const query = { packageCommandMessageId: messageID };
    const get = () => harness.call('get', historyPath);
    await expectPrivateCommandInput(harness, historyPath, query, recovered);
    expect((await get()).body).not.toHaveProperty('packageCommandRetry');
    expect((await get().query({ ...query, cwd: root })).status).toBe(404);
    expect((await get().query({ packageCommandMessageId: 'msg_unknown' })).status).toBe(404);
    nativeHistory = undefined;
    expect((await get().query(query)).status).toBe(503);
    nativeHistory = userMessage(nativeId, messageID);
    expect(await read()).toEqual(recovered);
  } finally {
    reopened.$client.close();
  }
});

it('refuses before the native command when SQLite cannot keep the selected input', async () => {
  const entry = (await readOpenCodePackageCommands(workspace)).find(({ name }) => name === COMMAND);
  const reference = installedCommandReference(entry!);
  const attachment = await uploadCommandFixture(harness, workspace);
  const db = harness.db().$client;
  db.exec(
    'CREATE TEMP TRIGGER refused_command_input BEFORE INSERT ON opencode_command_inputs ' +
      "BEGIN SELECT RAISE(ABORT, 'fixture cannot keep the input'); END"
  );
  const settled = vi.fn();
  const unsubscribe = onDispatchLifecycle((event) => {
    if (event.phase === 'settled') settled(event);
  });
  const issued = posted.mock.calls.length;
  const plain = sidecar.client.session.promptAsync.mock.calls.length;
  try {
    const response = await post('/' + COMMAND + ' lavender ribbon', {
      create: true,
      packageCommand: {
        kind: 'selected',
        reference,
        attachments: [{ filename: attachment.filename }],
      },
    });
    expect(response.status, JSON.stringify(response.body)).toBe(202);
    await vi.waitFor(() =>
      expect(settled).toHaveBeenCalledWith(
        expect.objectContaining({
          messageId: response.body.messageId,
          outcome: 'failed',
          reason: 'package-command-unavailable',
        })
      )
    );
    expect(posted).toHaveBeenCalledTimes(issued);
    expect(sidecar.client.session.promptAsync).toHaveBeenCalledTimes(plain);
    const queue = getMessageQueueStore();
    expect(queue?.list(sessionId)).toEqual([]);
    expect(queue?.listShown(sessionId)).toMatchObject([
      {
        id: response.body.messageId,
        restored: true,
        content: '/' + COMMAND + ' lavender ribbon',
        packageCommand: {
          reference,
          name: COMMAND,
          explicitlySelected: true,
          attachments: [attachment],
        },
      },
    ]);
    const projected = queue?.listShown(sessionId).map(toQueuedMessage);
    expect(projected).toMatchObject([
      { id: response.body.messageId, packageCommandRestored: true },
    ]);
    expect(projected?.[0]).not.toHaveProperty('canRestoreToComposer');
    expect(projected?.[0]).not.toHaveProperty('packageCommand');
    const query = {
      packageCommandMessageId: response.body.messageId,
      packageCommandSource: 'restored',
    };
    const historyPath = '/api/sessions/' + sessionId + '/messages';
    await rm(path.join(workspace, '.dork', '.temp', 'uploads', attachment.filename));
    const content = '/' + COMMAND + ' lavender ribbon';
    await expectPrivateCommandInput(harness, historyPath, query, {
      content,
      reference,
      name: COMMAND,
      attachments: [attachment],
    });
    db.exec('DROP TRIGGER refused_command_input');
    const fromDraft = { kind: 'selected', reference, restoredMessageId: response.body.messageId };
    expect(
      (await post(content, { packageCommand: { ...fromDraft, attachments: [attachment] } })).status
    ).toBe(409);
    expect(queue?.getRestoredCommand(sessionId, response.body.messageId)?.content).toBe(content);
    await expectSingleDraftReplacement(
      (client) => post(content, { packageCommand: fromDraft }, { 'X-Client-Id': client }),
      releaseAnswer,
      () => posted.mock.calls[issued],
      sidecar
    );
    expect(queue?.getRestoredCommand(sessionId, response.body.messageId)).toBeUndefined();
    expect(posted).toHaveBeenCalledTimes(issued + 1);
  } finally {
    unsubscribe();
    db.exec('DROP TRIGGER IF EXISTS refused_command_input');
  }
}, 15_000);

it('discards only the preparation its owner never posted', async () => {
  const entry = (await readOpenCodePackageCommands(workspace)).find(({ name }) => name === COMMAND);
  const reference = installedCommandReference(entry!);
  const content = '/' + COMMAND + ' lilac ribbon';
  const receipt = harness
    .db()
    .$client.prepare('SELECT content FROM opencode_command_inputs WHERE session_id = ?');
  const count = posted.mock.calls.length;
  const beforeNativeDispatch = vi.fn(() => {
    expect(receipt.all(sessionId)).toEqual([{ content }]);
    throw new Error('Fixture stopped before posting.');
  });
  const delivered = (async () => {
    for await (const _event of runtime.sendMessage(sessionId, content, {
      cwd: workspace,
      packageCommand: {
        name: COMMAND,
        reference,
        arguments: 'lilac ribbon',
        selectedInput: content,
        beforeNativeDispatch,
      },
    })) {
      // Drive the normal runtime generator through its teardown.
    }
  })();

  await expect(delivered).rejects.toThrow('Fixture stopped before posting.');
  expect(beforeNativeDispatch).toHaveBeenCalledOnce();
  expect(posted).toHaveBeenCalledTimes(count);
  expect(receipt.all(sessionId)).toEqual([]);
});

it('keeps a submitted command out of the restored drafts when native replies without evidence', async () => {
  const entry = (await readOpenCodePackageCommands(workspace)).find(({ name }) => name === COMMAND);
  const reference = installedCommandReference(entry!);
  nativeReplyStatus = 404;
  const sent = post('/' + COMMAND + ' uncertain ribbon', {
    create: true,
    packageCommand: { kind: 'selected', reference },
  }).then((response) => response);
  await vi.waitFor(() => expect(posted).toHaveBeenCalledTimes(1));
  const [request, { messageID }] = posted.mock.lastCall!;
  const nativeId = new URL(request.url).pathname.split('/')[2]!;
  expect(getMessageQueueStore()?.keptRowIds()).toEqual([]);
  releaseAnswer();
  const response = await sent;
  expect(response.status).toBe(202);
  const settled = vi.fn();
  const unsubscribe = onDispatchLifecycle((event) => {
    if (event.phase === 'settled') settled(event);
  });
  try {
    sidecar.emit(sessionIdle(nativeId));
    await vi.waitFor(() =>
      expect(settled).toHaveBeenCalledWith(
        expect.objectContaining({ messageId: response.body.messageId })
      )
    );
    expect(getMessageQueueStore()?.listShown(sessionId)).toEqual([]);
    await expect(runtime.readAcceptedCommandInput(workspace, sessionId, messageID)).rejects.toThrow(
      'Could not confirm the OpenCode command message.'
    );
    expect(posted).toHaveBeenCalledTimes(1);
    const row = harness
      .db()
      .$client.prepare(
        'SELECT oc_message_id AS id FROM opencode_command_inputs WHERE session_id = ?'
      )
      .get(sessionId);
    expect(row).toEqual({ id: messageID });
  } finally {
    unsubscribe();
  }
});
