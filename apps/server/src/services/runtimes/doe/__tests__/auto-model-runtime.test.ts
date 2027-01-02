import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { RuntimeRegistry } from '../../../core/runtime-registry.js';
import {
  locationBirth,
  sessionId,
  useBirthDb,
} from '../../../core/runtime-seam/__tests__/birth-write.fixture.js';
import { protocolFixture } from '../../../../../../../packages/doe/src/__tests__/protocol-fixture.js';
import type { DoeInferenceConfig } from '@dorkos/shared/config-schema';
import { doeProtocol } from '../models.js';
import { makeRuntime, drain, collect, model, projectDir } from './runtime-fixture.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../rooms/reseat/required-launch-store.js';

/** Whether credits are chosen, and every agent the payer rule was asked about. */
const credits = vi.hoisted(() => ({
  chosen: true,
  agentsAsked: [] as unknown[],
  runtimesAsked: [] as string[],
}));
vi.mock('../../../core/cloud/credits-model-gate.js', () => ({
  agentRunsOnCredits: (runtime: { type: string }, agent: unknown, accountNamedNow: boolean) => {
    credits.runtimesAsked.push(runtime.type);
    credits.agentsAsked.push({ agent, accountNamedNow });
    return credits.chosen;
  },
}));
vi.mock('../../../core/cloud/credits-defaults.js', () => ({
  creditsIsDefaultFor: (runtime: string) => {
    credits.runtimesAsked.push(runtime);
    return credits.chosen;
  },
}));
/** The agent this chat runs as: its home and its manifest. */
const agent = vi.hoisted(() => ({
  manifest: { id: 'agent-1', account: 'dorkos-credits', runtime: 'doe' } as Record<
    string,
    unknown
  > | null,
}));
vi.mock('@dorkos/shared/agent-facts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@dorkos/shared/agent-facts')>()),
  homeOf: () => '/agents/one',
  readHomeManifest: async () => agent.manifest,
}));
const auto = vi.hoisted(() => ({
  list: [{ value: 'picked', displayName: 'Picked', description: 'Chosen by DorkOS' }],
  ready: false,
  peek: null as null | { protocol: 'anthropic-messages'; model: { id: string } },
}));
vi.mock('../auto-model.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../auto-model.js')>()),
  listDoeCreditsModels: async () => auto.list,
  doeCreditsReady: () => auto.ready,
  peekDoeMenuProtocol: () => auto.peek?.protocol,
}));

const picked: DoeInferenceConfig = {
  source: 'dorkos-credits',
  provider: 'dorkos',
  protocol: 'anthropic-messages',
  endpoint: 'https://credits.example/anthropic',
  model: 'picked',
  contextWindow: 100_000,
  maxOutputTokens: 4_000,
};

beforeEach(() => {
  credits.chosen = true;
  credits.agentsAsked = [];
  credits.runtimesAsked = [];
  agent.manifest = { id: 'agent-1', account: 'dorkos-credits', runtime: 'doe' };
  auto.ready = false;
  auto.peek = null;
});

describe('a DorkOS chat with nothing configured', () => {
  it.each(['relink', 'stop'])(
    'stops before committing a pick during discovery (%s)',
    async (action) => {
      let current = true;
      const resolveModel = vi.fn(async () => model);
      const runtime = makeRuntime({
        inference: () => null,
        captureCreditsLink: () => () => current,
        chooseCreditsInference: async () => {
          if (action === 'stop') runtime.stopCreditsTurns();
          else current = false;
          return { inference: picked };
        },
        resolveModel,
      });
      const events = await drain(runtime, 'discover');
      expect(resolveModel).not.toHaveBeenCalled();
      expect(runtime.sessions.get('discover')?.inference).toBeUndefined();
      expect(events.some((event) => event.type === 'model_substituted')).toBe(false);
      if (action === 'relink')
        expect(events).toContainEqual(
          expect.objectContaining({
            type: 'error',
            data: expect.objectContaining({ code: 'credits_unavailable' }),
          })
        );
    }
  );

  it('asks the payer rule about this chat’s agent, then freezes what DorkOS picks', async () => {
    const resolveModel = vi.fn(async () => model);
    const chooseCreditsInference = vi.fn(async () => ({ inference: picked }));
    const runtime = makeRuntime({ inference: () => null, resolveModel, chooseCreditsInference });
    const events = await drain(runtime, 'auto');
    expect(events.filter((e) => e.type === 'error').map((e) => e.data)).toEqual([]);
    expect(credits.runtimesAsked).toContain('doe');
    expect(credits.agentsAsked).toEqual([
      { agent: { id: 'agent-1', account: 'dorkos-credits' }, accountNamedNow: false },
    ]);
    expect(chooseCreditsInference).toHaveBeenCalledWith([]);
    expect(resolveModel).toHaveBeenCalledWith(expect.objectContaining({ ...picked }));
    expect(runtime.sessions.get('auto')?.inference).toMatchObject({ model: 'picked' });
  });

  it('offers the chat’s model, its agent’s, then the preference, best first', async () => {
    agent.manifest = { id: 'agent-1', runtime: 'doe', model: 'agent-model' };
    const chooseCreditsInference = vi.fn(async () => ({ inference: picked }));
    const runtime = makeRuntime({
      inference: () => null,
      defaultModel: () => 'preferred',
      chooseCreditsInference,
    });
    runtime.ensureSession('ladder', { cwd: projectDir, permissionMode: 'default' });
    await runtime.updateSession('ladder', { model: 'chat-model' });
    await drain(runtime, 'ladder');
    expect(chooseCreditsInference).toHaveBeenCalledWith(['chat-model', 'agent-model', 'preferred']);
  });

  it('ignores an agent model written for another runtime', async () => {
    agent.manifest = { id: 'agent-1', runtime: 'claude-code', model: 'sonnet' };
    const chooseCreditsInference = vi.fn(async () => ({ inference: picked }));
    const runtime = makeRuntime({ inference: () => null, chooseCreditsInference });
    await drain(runtime);
    expect(chooseCreditsInference).toHaveBeenCalledWith([]);
  });

  it('says when its pick replaced a model credits do not serve, by name, and keeps the pick', async () => {
    const resolveModel = vi.fn(async () => model);
    const chooseCreditsInference = vi.fn(async () => ({
      inference: picked,
      replaced: { from: 'gone', fromName: 'Gone Model', toName: 'Picked' },
    }));
    const runtime = makeRuntime({ inference: () => null, resolveModel, chooseCreditsInference });
    runtime.ensureSession('swap', { cwd: projectDir, permissionMode: 'default' });
    await runtime.updateSession('swap', { model: 'gone' });
    const events = await drain(runtime, 'swap');
    expect(events.find((e) => e.type === 'model_substituted')?.data).toEqual({
      from: 'gone',
      fromName: 'Gone Model',
      to: 'picked',
      toName: 'Picked',
      reason: 'credits-not-covered',
    });
    expect(resolveModel).toHaveBeenCalledWith(expect.objectContaining({ model: 'picked' }));
    expect(runtime.sessions.get('swap')?.session.model).toBe('picked');
  });

  it.each(['normal', 'attempt failure', 'local failure'])(
    'announces a credits replacement once at the winning write (%s)',
    async (scenario) => {
      const wire = await protocolFixture('openai-completions', { holdFirst: true });
      const db = createTestDb();
      const settings = new RuntimeRegistry();
      settings.setDb(db);
      useBirthDb(db);
      const runtime = makeRuntime({
        engineFactory: undefined,
        inference: () => null,
        chooseCreditsInference: async ([requested]) =>
          requested === 'picked'
            ? { inference: picked }
            : {
                inference: picked,
                replaced: { from: 'gone', fromName: 'Gone', toName: 'Picked' },
              },
        resolveModel: async (config) => ({ ...model, endpoint: wire.endpoint, id: config.model }),
      });
      runtime.setSessionSettings(settings);
      try {
        await settings.persistSessionRuntime(
          sessionId,
          'doe',
          { kind: 'interactive' },
          undefined,
          locationBirth()
        );
        await settings.saveSessionSettings(sessionId, { model: 'gone' });
        runtime.ensureSession(sessionId, {
          cwd: projectDir,
          permissionMode: 'default',
          model: 'gone',
        });
        const saved = () =>
          db.$client
            .prepare('SELECT model, model_launch_state FROM session_metadata WHERE session_id = ?')
            .get(sessionId);
        const notice = { data: { from: 'gone', to: 'picked' } };
        const localFailure = scenario === 'local failure';
        if (scenario !== 'normal') {
          const store = localFailure
            ? new Database(join(dirname(runtime.sessions.models.identity!), 'sessions.sqlite'), {
                fileMustExist: true,
              })
            : db.$client;
          try {
            store.exec(
              localFailure
                ? `CREATE TRIGGER reject_write BEFORE UPDATE ON sessions
               WHEN json_extract(NEW.record, '$.session.model') = 'picked'
               BEGIN SELECT RAISE(ABORT, 'local failure'); END`
                : `CREATE TEMP TRIGGER reject_write BEFORE UPDATE OF model_launch_state
               ON session_metadata WHEN NEW.model_launch_state = 'attempted-v1'
               BEGIN SELECT RAISE(ABORT, 'attempt failure'); END`
            );
            const failed = await drain(runtime, sessionId);
            expect(failed.some((event) => event.type === 'error')).toBe(true);
            expect(wire.requests()).toBe(0);
            expect(saved()).toMatchObject(
              localFailure
                ? { model: 'picked', model_launch_state: 'attempted-v1' }
                : { model: 'gone', model_launch_state: 'pending-v1' }
            );
            expect(runtime.sessions.get(sessionId)?.session.model).toBe('gone');
            expect(runtime.sessions.get(sessionId)?.inference).toBeUndefined();
            expect(failed.filter((event) => event.type === 'model_substituted')).toMatchObject(
              localFailure ? [notice] : []
            );
            store.exec('DROP TRIGGER reject_write');
          } finally {
            if (localFailure) store.close();
          }
        }
        const running = drain(runtime, sessionId);
        try {
          await vi.waitFor(() => expect(wire.bodies.map((body) => body.model)).toEqual(['picked']));
          expect(runtime.sessions.get(sessionId)?.session.model).toBe('picked');
          expect(runtime.sessions.get(sessionId)?.inference).toMatchObject({ model: 'picked' });
          expect(saved()).toMatchObject({ model: 'picked', model_launch_state: 'attempted-v1' });
        } finally {
          wire.release();
          await running;
        }
        const events = await running;
        expect(wire.requests()).toBe(1);
        expect(events.some((event) => event.type === 'error')).toBe(false);
        expect(events.filter((event) => event.type === 'model_substituted')).toMatchObject(
          localFailure ? [] : [notice]
        );
        expect(saved()).toMatchObject({ model: 'picked', model_launch_state: 'established-v1' });
      } finally {
        await wire.close();
        db.$client.close();
      }
    }
  );

  it.each(['choice', 'resolution', 'credentials', 'beat', 'compact', 'durable edit'])(
    'keeps a newer saved model during first %s and sends only the retry',
    async (stage) => {
      const wire = await protocolFixture('openai-completions');
      const db = createTestDb();
      const settings = new RuntimeRegistry();
      settings.setDb(db);
      const id = sessionId;
      const available = { value: 'newer', displayName: 'Newer', description: 'Also available' };
      auto.list.push(available);
      let reached!: () => void;
      let release!: () => void;
      const entered = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const pausedAt = stage === 'credentials' || stage === 'resolution' ? stage : 'choice';
      async function pause(at: string) {
        if (at === pausedAt) {
          reached();
          await held;
        }
      }
      const runtime = makeRuntime({
        engineFactory: undefined, // Use the actual Doe engine and only script its remote edges.
        inference: () => null,
        chooseCreditsInference: async ([requested]) => {
          await pause('choice');
          return requested === 'newer'
            ? {
                inference: {
                  ...picked,
                  model: requested,
                  protocol: 'openai-chat-completions' as const,
                },
              }
            : { inference: picked, replaced: { from: 'gone', fromName: 'Gone', toName: 'Picked' } };
        },
        resolveModel: async (config) => {
          await pause('resolution');
          return {
            ...model,
            protocol: doeProtocol(config.protocol),
            endpoint: wire.endpoint,
            id: config.model,
            credentials: async () => {
              await pause('credentials');
              return undefined;
            },
          };
        },
      });
      runtime.setSessionSettings(settings);
      runtime.ensureSession(id, { cwd: projectDir, permissionMode: 'default' });
      let first: ReturnType<typeof drain> | undefined;
      let beatFailure: unknown;
      try {
        useBirthDb(db);
        await settings.persistSessionRuntime(
          id,
          'doe',
          { kind: 'interactive' },
          undefined,
          locationBirth()
        );
        await runtime.updateSession(id, { model: 'gone' });
        if (stage === 'beat') {
          first = runtime.runBeat(id, { id: 'early', prompt: 'Check progress' }).then(
            () => [],
            (error: unknown) => {
              beatFailure = error;
              return [];
            }
          );
        } else if (stage === 'compact') {
          first = collect(runtime.executeCommandIntent(id, 'compact'));
        } else first = drain(runtime, id);
        await Promise.race([
          entered,
          first.then(() => {
            throw new Error('Missed the model wait');
          }),
        ]);
        // Both the picker and PATCH's session catalog must stay unfrozen.
        expect((await settings.getSessionSettings(id))?.model).toBe('gone');
        expect(await runtime.autoCreditsModels(id)).toEqual(auto.list);
        expect(await runtime.getSupportedModels(id)).toContainEqual(available);
        if (stage === 'durable edit') await settings.saveSessionSettings(id, { model: 'newer' });
        else await runtime.updateSession(id, { model: 'newer' });
        release();
        const stale = await first;
        expect((await settings.getSessionSettings(id))?.model).toBe('newer');
        expect(runtime.sessions.get(id)?.session.model).toBe(
          stage === 'durable edit' ? 'gone' : 'newer'
        );
        expect(runtime.sessions.get(id)?.inference).toBeUndefined();
        expect(wire.requests()).toBe(0);
        expect(stale.some((event) => event.type === 'model_substituted')).toBe(false);
        const message = 'Your model changed. Send your message again.';
        if (stage === 'beat') expect(beatFailure).toEqual(new Error(message));
        else
          expect(stale).toContainEqual(
            expect.objectContaining({ type: 'error', data: expect.objectContaining({ message }) })
          );
        const retry = await drain(runtime, id);
        expect(retry.some((event) => event.type === 'error')).toBe(false);
        expect(wire.bodies.map((body) => body.model)).toEqual(['newer']);
        expect(runtime.sessions.get(id)?.inference).toMatchObject({
          model: 'newer',
          protocol: 'openai-chat-completions',
        });
      } finally {
        release();
        await first?.catch(() => {});
        auto.list.pop();
        await wire.close();
        db.$client.close();
      }
    }
  );

  it.each(['temporary', 'saved'])(
    'keeps a one-turn model (%s) out of saved settings',
    async (requested) => {
      const resolveModel = vi.fn(async (_config: DoeInferenceConfig) => model);
      const runtime = makeRuntime({
        inference: () => null,
        resolveModel,
        chooseCreditsInference: async () => {
          expect(
            await runtime.updateSession('temp', { permissionMode: 'acceptEdits' })
          ).toMatchObject({ updated: true, permissionModePendingUntilNextTurn: true });
          return { inference: picked };
        },
      });
      runtime.ensureSession('temp', { cwd: projectDir, permissionMode: 'default' });
      await runtime.updateSession('temp', { model: 'saved' });
      const events = await collect(runtime.sendMessage('temp', 'Hello', { model: requested }));
      expect(events.some((event) => event.type === 'error')).toBe(false);
      expect(runtime.sessions.get('temp')?.session).toMatchObject({
        model: 'saved',
        permissionMode: 'acceptEdits',
      });
      await collect(runtime.sendMessage('temp', 'Continue'));
      expect(resolveModel.mock.calls.map(([config]) => config.model)).toEqual(['picked', 'saved']);
    }
  );

  it('carries the catalog id forward for a variant id, so later turns resolve', async () => {
    const resolveModel = vi.fn(async (_config: DoeInferenceConfig) => model);
    const chooseCreditsInference = vi.fn(async () => ({
      inference: { ...picked, model: 'claude-opus-5-5' },
    }));
    const runtime = makeRuntime({ inference: () => null, resolveModel, chooseCreditsInference });
    runtime.ensureSession('variant', { cwd: projectDir, permissionMode: 'default' });
    await runtime.updateSession('variant', { model: 'claude-opus-5-5[1m]' });
    const events = await drain(runtime, 'variant');
    expect(events.some((e) => e.type === 'model_substituted')).toBe(false);
    expect(runtime.sessions.get('variant')?.session.model).toBe('claude-opus-5-5');
    await drain(runtime, 'variant');
    for (const [config] of resolveModel.mock.calls)
      expect(config).toMatchObject({ model: 'claude-opus-5-5' });
  });

  it('refuses with a credits refusal when DorkOS has nothing to pick, never another payer', async () => {
    const resolveModel = vi.fn();
    const { CreditsUnavailableError } = await import('../../../core/cloud/credits-protocols.js');
    const runtime = makeRuntime({
      inference: () => null,
      resolveModel,
      chooseCreditsInference: async () => {
        throw new CreditsUnavailableError('no-models', 'DorkOS');
      },
    });
    const events = await drain(runtime);
    expect(events.find((e) => e.type === 'error')?.data).toMatchObject({
      code: 'credits_unavailable',
      reason: 'no-models',
    });
    expect(resolveModel).not.toHaveBeenCalled();
  });

  it('asks a person to connect AI when credits are off, even with a preferred model', async () => {
    credits.chosen = false;
    const chooseCreditsInference = vi.fn();
    const resolveModel = vi.fn();
    const runtime = makeRuntime({
      inference: () => null,
      defaultModel: () => 'preferred',
      resolveModel,
      chooseCreditsInference,
    });
    const events = await drain(runtime);
    expect(events.find((e) => e.type === 'error')?.data).toMatchObject({
      message: 'Connect AI to use this agent.',
    });
    expect(chooseCreditsInference).not.toHaveBeenCalled();
    expect(resolveModel).not.toHaveBeenCalled();
  });

  it('keeps a started chat’s payer and model when settings change between turns', async () => {
    let preferred: string | null = null;
    const resolveModel = vi.fn(async () => model);
    const chooseCreditsInference = vi.fn(async () => ({ inference: picked }));
    const runtime = makeRuntime({
      inference: () => null,
      defaultModel: () => preferred,
      resolveModel,
      chooseCreditsInference,
    });
    await drain(runtime, 'frozen');
    credits.chosen = false;
    preferred = 'something-else';
    const events = await drain(runtime, 'frozen');
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(chooseCreditsInference).toHaveBeenCalledTimes(1);
    expect(resolveModel).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: 'dorkos-credits', model: 'picked' })
    );
  });

  it('lists the catalog models DorkOS picks from, and nothing off credits', async () => {
    const runtime = makeRuntime({ inference: () => null });
    expect(await runtime.getSupportedModels()).toEqual(auto.list);
    expect(await runtime.autoCreditsModels()).toEqual(auto.list);
    credits.chosen = false;
    expect(await runtime.getSupportedModels()).toEqual([]);
    const configured = makeRuntime({ inference: () => picked });
    expect(await configured.autoCreditsModels()).toBeNull();
  });

  it('reads as ready exactly when DorkOS can run a chat on credits', async () => {
    const runtime = makeRuntime({ inference: () => null });
    const ready = async () =>
      (await runtime.checkDependencies()).find((d) => d.name === 'Model authentication')?.status;
    expect(await ready()).toBe('missing');
    auto.ready = true;
    expect(await ready()).toBe('satisfied');
    auto.peek = { protocol: 'anthropic-messages', model: { id: 'picked' } };
    expect(runtime.getCreditsProtocol()).toBe('anthropic-messages');
  });
});
