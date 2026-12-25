/** Real saved-folder birth and dispatch, using the pinned SDK with a scripted transport. */
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { sql } from '@dorkos/db';
import { createOpencodeClient } from '@opencode-ai/sdk';
import { beforeAll, expect, it, vi } from 'vitest';
import { cwd, harness, row } from '../../../../routes/__tests__/sessions-person-birth.fixture.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { onDispatchLifecycle } from '../../../session/message-dispatcher.js';
import { disposeProjector } from '../../../session/session-state-projector.js';
import { setTurnContextStore } from '../../../session/turn-context/record-turn-context.js';
import { TurnContextStore } from '../../../session/turn-context/turn-context-store.js';
import { OpenCodeRuntime } from '../opencode-runtime.js';
import { OpenCodeSessionMap } from '../sessions/session-map.js';
import {
  assistantMessage,
  messageUpdated,
  sessionIdle,
  userMessage,
} from './opencode-sse-fixtures.js';
import { COMMAND, installFixture } from './installed-command-package-fixture.js';
import { scriptedInstalledCommandSidecar } from './installed-command-sidecar-fixture.js';
import { registerWithTestRunIds } from '../../../../__tests__/setup/turn-rules-wiring.js';

beforeAll(async () => {
  const root = dirname(cwd);
  await installFixture(root, join(root, 'dork-home'), cwd, 1);
});

it.each([
  'prompt',
  'command',
  'unrelated responses',
  'unconfirmed prompt',
  'unconfirmed command',
  'changed choice',
  'cancelled',
  'rekeyed',
  'idle only',
  'choice during preparation',
  'write failed',
])('records the first OpenCode answer only for the dispatched request (%s)', async (scenario) => {
  const command = scenario === 'command' || scenario === 'unconfirmed command';
  const root = dirname(cwd);
  const model = { providerID: 'fixture', modelID: 'orchard' };
  const requests: unknown[] = [];
  const moved = randomUUID();
  async function fetch(request: Request) {
    const path = new URL(request.url).pathname;
    const body = (await request.json()) as { messageID: string; model: unknown };
    requests.push({
      path,
      model: body.model,
      messageID: body.messageID,
      state: row(id)?.modelLaunchState,
    });
    const native = path.split('/')[2]!;
    const answer = {
      ...assistantMessage(native, { completed: true }),
      ...model,
      parentID: body.messageID,
      finish: 'stop',
    };
    if (scenario === 'changed choice')
      await runtimeRegistry.saveSessionSettings(id, { model: 'fixture/pear' });
    if (scenario === 'cancelled') await runtime.interruptQuery(id);
    if (scenario === 'rekeyed') await runtimeRegistry.rekeySessionSettings(id, moved);
    if (scenario !== 'unconfirmed command') {
      sidecar.emit(messageUpdated({ ...userMessage(native, body.messageID), model }));
    }
    if (scenario === 'unrelated responses') {
      for (const other of [
        { id: '' },
        { parentID: 'msg_other' },
        { sessionID: 'ses_child' },
        { modelID: 'pear' },
        { providerID: 'other' },
        { summary: true },
        { finish: 'tool-calls' },
        { tokens: { ...answer.tokens, output: 0 } },
        { error: { name: 'UnknownError' as const, data: { message: 'No answer' } } },
        { time: { created: answer.time.created } },
      ])
        sidecar.emit(messageUpdated({ ...answer, ...other }));
    } else if (scenario !== 'idle only') sidecar.emit(messageUpdated(answer));
    sidecar.emit(sessionIdle(native));
    if (scenario === 'unconfirmed prompt' || scenario === 'unconfirmed command')
      return Response.json({ message: 'No reply' }, { status: 400 });
    return command
      ? Response.json({ info: answer, parts: [] })
      : new Response(null, { status: 204 });
  }
  const { provider, sidecar } = scriptedInstalledCommandSidecar(root, cwd, fetch);
  const sdk = createOpencodeClient({ baseUrl: 'http://opencode.example.test', fetch });
  Object.assign(sidecar.client.session, {
    promptAsync: sdk.session.promptAsync.bind(sdk.session),
  });
  const runtime = new OpenCodeRuntime({
    provider,
    modelDirectory: cwd,
    sessionMap: new OpenCodeSessionMap(harness.db()),
  });
  registerWithTestRunIds(runtimeRegistry, runtime);
  runtime.setSessionSettings(runtimeRegistry);
  const location = await harness.call('post', '/api/session-locations').send({ cwd });
  const created = await harness
    .call('post', `/api/session-locations/${location.body.id}/chats`)
    .send({});
  expect(created.status).toBe(201);
  const id: string = created.body.sessionId;
  const settled = vi.fn();
  const contexts = new TurnContextStore(harness.db());
  setTurnContextStore(contexts);
  const stop = onDispatchLifecycle((event) => {
    if (event.phase === 'settled' && event.sessionId === id) settled();
  });
  try {
    const saved = await harness
      .call('patch', `/api/sessions/${id}?cwd=${encodeURIComponent(cwd)}`)
      .send({ runtime: 'opencode', model: 'fixture/orchard' });
    expect(saved.status).toBe(200);
    expect(row(id)?.modelLaunchState).toBe('pending-v1');
    if (scenario === 'write failed') {
      harness.db().run(sql`CREATE TEMP TRIGGER reject_attempt BEFORE UPDATE OF model_launch_state
          ON session_metadata WHEN NEW.model_launch_state = 'attempted-v1'
          BEGIN SELECT RAISE(ABORT, 'Fixture write refused'); END`);
    }
    if (scenario === 'choice during preparation') {
      sidecar.client.app.agents.mockImplementationOnce(async () => {
        await runtime.updateSession(id, { model: 'fixture/pear' });
        return { data: [] };
      });
    }
    const sent = await harness
      .call('post', `/api/sessions/${id}/messages`)
      .set('X-Client-Id', 'fixture-window')
      .send({
        runtime: 'opencode',
        cwd,
        create: true,
        content: command ? '/' + COMMAND + ' orchard' : 'Hello',
      });
    expect(sent.status).toBe(202);
    await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
    expect(runtime.hasRunningTurns()).toBe(false);
    if (scenario === 'choice during preparation' || scenario === 'write failed') {
      expect(requests).toEqual([]);
      expect(contexts.listTurnContextsForSession(id)).toHaveLength(0);
      expect(row(id)).toMatchObject({
        model: scenario === 'write failed' ? 'fixture/orchard' : 'fixture/pear',
        modelLaunchState: 'pending-v1',
      });
      return;
    }
    if (scenario === 'prompt') expect(contexts.listTurnContextsForSession(id)).toHaveLength(1);
    expect(requests).toEqual([
      {
        path: expect.stringMatching(command ? /\/command$/ : /\/prompt_async$/),
        model: command ? 'fixture/orchard' : model,
        messageID: expect.stringMatching(/^msg_[0-9a-f]{26}$/),
        state: 'attempted-v1',
      },
    ]);
    expect(row(scenario === 'rekeyed' ? moved : id)).toMatchObject({
      model: scenario === 'changed choice' ? 'fixture/pear' : 'fixture/orchard',
      modelLaunchState:
        scenario === 'prompt' || scenario === 'command' ? 'established-v1' : 'attempted-v1',
    });
  } finally {
    setTurnContextStore(null);
    if (scenario === 'write failed') harness.db().run(sql`DROP TRIGGER IF EXISTS reject_attempt`);
    stop();
    sidecar.end();
    disposeProjector(id);
  }
});
