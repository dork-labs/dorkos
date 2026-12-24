/** A real saved-folder birth, settings, dispatcher and Codex over the scripted app-server. */
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { eq, sessionMetadata, sql } from '@dorkos/db';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { registerWithTestRunIds } from '../../__tests__/setup/turn-rules-wiring.js';
import { CodexRuntime } from '../../services/runtimes/codex/codex-runtime.js';
import { CodexThreadMap } from '../../services/runtimes/codex/thread-map.js';
import {
  makeAppServerHarness,
  PERSON_HOME,
} from '../../services/runtimes/codex/__tests__/app-server-harness.js';
import { onDispatchLifecycle } from '../../services/session/message-dispatcher.js';
import { disposeProjector } from '../../services/session/session-state-projector.js';
import { cwd, harness, row } from './sessions-person-birth.fixture.js';

it.each([
  'unknown menu',
  'replacement',
  'no reply',
  'lost answer',
  'custom model',
  'choice changed',
  'late choice',
  'account changed',
  'agent attached',
  'write failed',
])('records only an owned first Codex response (%s)', async (scenario) => {
  const h = makeAppServerHarness();
  const home = h.host.home(PERSON_HOME);
  const runtime = new CodexRuntime({
    transport: h.transport,
    threadMap: new CodexThreadMap(harness.db()),
    resolveBinary: async () => '/fake/codex',
    modelCatalog: { getSupportedModels: async () => [] },
    defaultCwd: cwd,
  });
  registerWithTestRunIds(runtimeRegistry, runtime);
  runtimeRegistry.setDefault('codex');
  runtime.setSessionSettings(runtimeRegistry);
  const location = await harness.call('post', '/api/session-locations').send({ cwd });
  const created = await harness
    .call('post', `/api/session-locations/${location.body.id}/chats`)
    .send({});
  expect(created.status).toBe(201);
  const id = created.body.sessionId as string;
  const settled = vi.fn();
  const stop = onDispatchLifecycle((event) => {
    if (event.phase === 'settled' && event.sessionId === id) settled();
  });
  try {
    const saved = await harness
      .call('patch', `/api/sessions/${id}?cwd=${encodeURIComponent(cwd)}`)
      .send({ runtime: 'codex', model: 'orchard' });
    expect(saved.status).toBe(200);
    expect(row(id)).toMatchObject({ model: 'orchard', modelLaunchState: 'pending-v1' });
    const attachedAgent = join(cwd, 'fixture-agent');
    if (scenario === 'agent attached') expect(row(id)?.agentPath).toBeNull();
    let competingWrite: Promise<unknown> | undefined;
    if (scenario === 'write failed') {
      harness.db().run(sql`CREATE TEMP TRIGGER reject_attempt BEFORE UPDATE OF model_launch_state
        ON session_metadata WHEN NEW.model_launch_state = 'attempted-v1'
        BEGIN SELECT RAISE(ABORT, 'Fixture write refused'); END`);
    }
    if (scenario === 'custom model') home.config.model_provider = 'orchard';
    home.modelList = () => {
      if (scenario === 'lost answer') home.processes[0]!.exitOnTurnStart = true;
      if (scenario === 'choice changed')
        competingWrite = runtimeRegistry.saveSessionSettings(id, { model: 'new-choice' });
      if (scenario === 'account changed')
        home.processes[0]!.send({ method: 'account/updated', params: {} });
      if (scenario === 'agent attached') {
        harness
          .db()
          .update(sessionMetadata)
          .set({ agentPath: attachedAgent })
          .where(eq(sessionMetadata.sessionId, id))
          .run();
      }
      return {
        data:
          scenario === 'replacement' || scenario === 'account changed'
            ? [
                {
                  model: 'pear',
                  displayName: 'Pear',
                  description: '',
                  isDefault: true,
                  supportedReasoningEfforts: [],
                },
              ]
            : [],
        nextCursor: null,
      };
    };
    const observed: unknown[] = [];
    home.nextTurn(async (ctx) => {
      observed.push(row(id)?.modelLaunchState);
      ctx.tokenUsage(120, 200000, 0);
      ctx.emit('item/agentMessage/delta', { turnId: 'earlier', itemId: 'old', delta: 'Earlier' });
      await ctx.tick();
      observed.push(row(id)?.modelLaunchState);
      if (scenario === 'late choice')
        await runtimeRegistry.saveSessionSettings(id, { model: 'new-choice' });
      if (scenario !== 'no reply') ctx.agentMessage('The pears are ready.');
      ctx.complete();
    });
    const sent = await harness
      .call('post', `/api/sessions/${id}/messages`)
      .send({ runtime: 'codex', cwd, create: true, content: 'How is the orchard?' });
    expect(sent.status).toBe(202);
    await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
    await competingWrite;
    const requests = home.processes.flatMap((process) => process.requestsOf('turn/start'));
    if (
      ['choice changed', 'account changed', 'agent attached', 'write failed'].includes(scenario)
    ) {
      expect(requests).toHaveLength(0);
      expect(row(id)).toMatchObject({
        runtime: 'codex',
        model: scenario === 'choice changed' ? 'new-choice' : 'orchard',
        modelLaunchState: 'pending-v1',
      });
      if (scenario === 'agent attached') expect(row(id)?.agentPath).toBe(attachedAgent);
      return;
    }
    const model = scenario === 'replacement' ? 'pear' : 'orchard';
    expect(requests).toMatchObject([{ model }]);
    if (scenario === 'lost answer') {
      expect(observed).toEqual([]);
      expect(row(id)?.modelLaunchState).toBe('attempted-v1');
      return;
    }
    if (scenario === 'custom model')
      expect(home.processes[0]!.requestsOf('model/list')).toHaveLength(0);
    expect(observed).toEqual(['attempted-v1', 'attempted-v1']);
    expect(row(id)).toMatchObject({
      runtime: 'codex',
      model: scenario === 'late choice' ? 'new-choice' : model,
      modelLaunchState: ['no reply', 'late choice'].includes(scenario)
        ? 'attempted-v1'
        : 'established-v1',
    });
    if (scenario === 'no reply') {
      // A temporary model's successful reply is no evidence for the saved choice.
      const temporary: string[] = [];
      for await (const event of runtime.sendMessage(id, 'One quick note', {
        cwd,
        model: 'temporary',
      }))
        temporary.push(event.type);
      expect(temporary).toContain('text_delta');
      expect(row(id)).toMatchObject({ model, modelLaunchState: 'attempted-v1' });
    }
  } finally {
    if (scenario === 'write failed') harness.db().run(sql`DROP TRIGGER IF EXISTS reject_attempt`);
    stop();
    disposeProjector(id);
    await runtime.shutdown();
  }
});
