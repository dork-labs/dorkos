/**
 * What an OpenCode sidecar on DorkOS credits is handed (ADR 261002-221210): the
 * credits provider as the only one enabled, pointed at the loopback relay with
 * the boot's key, no credits token anywhere, and none of the person's own
 * provider keys. The installed binary's behaviour with this
 * config is proved in `credits-mode.binary.test.ts`.
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { eq, sessionMetadata } from '@dorkos/db';
import type { InferenceModel, InferenceToken } from '@dork-labs/cloud-api';
import tokenFixture from '@dork-labs/cloud-api/fixtures/v1/inference/token.json' with { type: 'json' };

const choice = vi.hoisted(() => ({ credits: false }));
vi.mock('../../../core/cloud/credits-defaults.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../core/cloud/credits-defaults.js')>()),
  creditsIsDefaultFor: (runtime: string) => runtime === 'opencode' && choice.credits,
}));
const link = vi.hoisted(() => ({ linked: true }));
vi.mock('../../../core/cloud/v1-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../core/cloud/v1-client.js')>()),
  isCloudLinked: () => link.linked,
  captureCloudV1Context: () => null,
}));

import { __setCreditsStateForTests } from '../../../core/cloud/credits-inference.js';
import { __setCreditsCatalogForTests } from '../../../core/cloud/credits-models.js';
import { CREDITS_PROVIDER_ID } from '../../shared/credits/environment.js';
import { planOpenCodeSidecar, planOpenCodeTurn } from '../credits-mode.js';
import { RuntimeRegistry } from '../../../core/runtime-registry.js';
import { OpenCodeRuntime } from '../opencode-runtime.js';
import { OpenCodeSessionMap } from '../sessions/session-map.js';
import { assistantMessage, messageUpdated, sessionIdle } from './opencode-sse-fixtures.js';
import { scriptedSidecar } from './tool-turn/sidecar.js';
import {
  OPENCODE_OWN_PLAN,
  creditsModelFor,
  openCodeCreditsConfig,
  openCodeCreditsEnv,
  planSidecarWithoutCloud,
  planTurnWithoutCloud,
} from '../credits-sidecar.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../rooms/reseat/required-launch-store.js';

const TOKEN: InferenceToken = {
  ...tokenFixture,
  served: ['anthropicMessages', 'openaiChat'],
  expiresAt: '2999-01-01T00:00:00.000Z',
};
/** A relay grant, as the sidecar manager hands one to a boot. */
const RELAY = { baseUrl: 'http://127.0.0.1:9/relay/openai-chat-completions', key: 'relay-key' };
const model = (id: string, tools: boolean): InferenceModel => ({
  id,
  displayName: id,
  contextWindow: 1000,
  maxOutputTokens: 100,
  supports: { tools, promptCaching: false, streaming: true, thinking: false },
});

afterEach(() => {
  choice.credits = false;
  link.linked = true;
  __setCreditsStateForTests({ token: null });
  __setCreditsCatalogForTests(null);
});

describe('saving an OpenCode credits suggestion', () => {
  const other = 'dorkos-credits/other';

  async function chat(saved: string, bound = true, prepareTurn = planOpenCodeTurn) {
    choice.credits = true;
    __setCreditsStateForTests({ token: TOKEN });
    __setCreditsCatalogForTests([
      { ...model('suggested', true), protocols: ['openaiChat'], recommendedOn: ['openaiChat'] },
      { ...model('other', true), protocols: ['openaiChat'] },
      { ...model('maker/other', true), protocols: ['openaiChat'] },
    ]);
    const cwd = await mkdtemp(join(tmpdir(), 'oc-choice-'));
    const db = createTestDb();
    const sessions = new RuntimeRegistry();
    sessions.setDb(db);
    const sidecar = scriptedSidecar(cwd);
    const runtime = new OpenCodeRuntime({
      provider: {
        getClient: async () => sidecar.sdk,
        peekClient: () => sidecar.sdk,
        prepareTurn,
      },
      sessionMap: new OpenCodeSessionMap(db),
    });
    onTestFinished(async () => {
      sidecar.end();
      db.$client.close();
      await rm(cwd, { recursive: true, force: true });
    });
    const prompt = sidecar.client.session.promptAsync;
    prompt.mockImplementation(async () => {
      sidecar.emit(
        sessionIdle((await sidecar.client.session.create.mock.results.at(-1)!.value).data.id)
      );
      return {};
    });
    const id = randomUUID();
    sessions.register(runtime);
    runtime.setSessionSettings(sessions);
    if (bound) {
      await sessions.persistSessionRuntime(id, 'opencode', { kind: 'interactive' }, cwd);
      await runtime.updateSession(id, { model: saved });
    } else runtime.ensureSession(id, { permissionMode: 'default', model: saved });
    return { id, cwd, runtime, prompt, sessions, sidecar, db };
  }

  it.each([
    ['other', 'other'],
    ['other[1m]', 'other'],
    ['maker/other', 'maker/other'],
    [other, 'other'],
  ])(
    'sends and confirms the covered choice %s without replacing the saved value',
    async (saved, modelID) => {
      const { id, cwd, runtime, prompt, sidecar, db } = await chat(saved);
      const chatRow = eq(sessionMetadata.sessionId, id);
      db.update(sessionMetadata).set({ modelLaunchState: 'pending-v1' }).where(chatRow).run();
      const model = { providerID: CREDITS_PROVIDER_ID, modelID };
      prompt.mockImplementationOnce(
        async (input?: { path: { id: string }; body: { messageID: string } }) => {
          if (!input) throw new Error('Missing prompt');
          sidecar.emit(
            messageUpdated({
              ...assistantMessage(input.path.id, { completed: true }),
              ...model,
              parentID: input.body.messageID,
              finish: 'stop',
            })
          );
          sidecar.emit(sessionIdle(input.path.id));
          return { response: new Response(null, { status: 204 }) };
        }
      );
      const events = [];
      for await (const event of runtime.sendMessage(id, 'Hello', { cwd })) events.push(event.type);
      expect(events).not.toContain('model_substituted');
      expect(prompt).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          body: expect.objectContaining({ model }),
        })
      );
      expect(db.select().from(sessionMetadata).where(chatRow).get()).toMatchObject({
        model: saved,
        modelLaunchState: 'established-v1',
      });
    }
  );

  it('asks for a model without sending or changing the saved choice when none is recommended', async () => {
    const { id, cwd, runtime, prompt, sessions } = await chat('previous/model');
    __setCreditsCatalogForTests(
      ['first', 'second'].map((id) => ({
        ...model(id, true),
        protocols: ['openaiChat'],
        recommendedOn: [],
      }))
    );
    const events = [];
    for await (const event of runtime.sendMessage(id, 'Hello', { cwd })) events.push(event);
    expect(
      events.filter((event) => event.type === 'error' || event.type === 'model_substituted')
    ).toMatchObject([{ type: 'error', data: { category: 'model_unavailable' } }]);
    expect(prompt).not.toHaveBeenCalled();
    expect(await sessions.getSessionSettings(id)).toMatchObject({ model: 'previous/model' });
  });

  it.each(['prompt', 'summary', 'prompt on a busy legacy sidecar'])(
    'refuses a %s when the prepared plan lost the model',
    async (kind) => {
      const { id, cwd, runtime, prompt, sidecar, sessions } = await chat(
        'other',
        true,
        async () => {
          if (kind === 'prompt on a busy legacy sidecar')
            return {
              mode: 'credits',
              fingerprint: 'credits:old',
              models: [model('old', true)],
              currentModels: (await planOpenCodeTurn()).models,
            };
          __setCreditsCatalogForTests([{ ...model('new', true), protocols: ['openaiChat'] }]);
          return planOpenCodeTurn();
        }
      );
      const summarize = vi.fn(async () => {
        throw new Error('Unexpected summary');
      });
      Object.assign(sidecar.client.session, { summarize });
      const turn =
        kind !== 'summary'
          ? runtime.sendMessage(id, 'Hello', { cwd })
          : runtime.executeCommandIntent(id, 'compact', { cwd });
      const events = [];
      for await (const event of turn) events.push(event);
      expect(events.filter((event) => event.type === 'error')).toMatchObject([
        { data: { category: 'model_unavailable', reason: 'model-unverified' } },
      ]);
      expect(prompt).not.toHaveBeenCalled();
      expect(summarize).not.toHaveBeenCalled();
      expect(runtime.hasRunningTurns()).toBe(false);
      expect(await sessions.getSessionSettings(id)).toMatchObject({ model: 'other' });
    }
  );

  it.each(['before the notice', 'after the notice'])(
    'keeps a new choice made %s and sends nothing',
    async (when) => {
      const { id, cwd, runtime, prompt, sessions } = await chat('previous/model');
      const turn = runtime.sendMessage(id, 'Hello', { cwd });
      const first = turn.next();
      if (when === 'after the notice')
        expect((await first).value).toMatchObject({ type: 'model_substituted' });
      await runtime.updateSession(id, { model: other });
      const result = when === 'before the notice' ? first : turn.next();
      await expect(result).rejects.toThrow('Your model changed. Send your message again.');
      expect(await sessions.getSessionSettings(id)).toMatchObject({ model: other });
      expect(prompt).not.toHaveBeenCalled();
    }
  );

  it('checks the durable choice again after preparing the sidecar', async () => {
    const { id, cwd, runtime, prompt, sessions, sidecar } = await chat('previous/model');
    sidecar.client.app.agents.mockImplementationOnce(async () => {
      expect(await sessions.getSessionSettings(id)).toMatchObject({
        model: 'dorkos-credits/suggested',
      });
      await sessions.saveSessionSettings(id, { model: other });
      return { data: [] };
    });
    const turn = runtime.sendMessage(id, 'Hello', { cwd });
    expect((await turn.next()).value).toMatchObject({ type: 'model_substituted' });
    await expect(turn.next()).rejects.toThrow('Your model changed. Send your message again.');
    expect(await sessions.getSessionSettings(id)).toMatchObject({ model: other });
    expect(prompt).not.toHaveBeenCalled();
    expect(runtime.hasRunningTurns()).toBe(false);
  });

  it.each([
    {
      name: 'ordinary saved choice',
      saved: 'previous/model',
      expected: 'dorkos-credits/suggested',
    },
    { name: 'temporary choice', saved: other, override: 'temporary/model', expected: other },
    {
      name: 'equal temporary choice',
      saved: 'previous/model',
      override: 'previous/model',
      expected: 'previous/model',
    },
    { name: 'missing durable row', saved: 'previous/model', expected: null },
  ])(
    'sends the suggestion and preserves the correct settings for $name',
    async ({ saved, override, expected }) => {
      const { id, cwd, runtime, prompt, sessions } = await chat(saved, expected !== null);
      const events = [];
      for await (const event of runtime.sendMessage(id, 'Hello', { cwd, model: override }))
        events.push(event.type);
      expect(events).toContain('model_substituted');
      expect(events.at(-1)).toBe('done');
      expect(prompt).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          body: expect.objectContaining({
            model: { providerID: 'dorkos-credits', modelID: 'suggested' },
          }),
        })
      );
      const stored = await sessions.getSessionSettings(id);
      if (expected === null) expect(stored).toBeNull();
      else expect(stored).toMatchObject({ model: expected });
    }
  );
});

describe('the credits sidecar’s environment', () => {
  it('drops the person’s provider keys and endpoint, and carries no credits token at all', () => {
    const env = openCodeCreditsEnv({
      PATH: '/bin',
      Https_Proxy: 'http://proxy.invalid',
      NO_PROXY: 'localhost',
      NODE_EXTRA_CA_CERTS: '/fixture/ca.pem',
      OPENROUTER_API_KEY: 'person',
      OPENAI_API_KEY: 'person',
      ANTHROPIC_API_KEY: 'person',
      OPENAI_BASE_URL: 'https://elsewhere.invalid',
      GITHUB_TOKEN: 'gh',
      DORKOS_CREDITS_TOKEN_OLD: 'a token that must not ride along',
    });
    expect(env).toEqual({
      PATH: '/bin',
      Https_Proxy: 'http://proxy.invalid',
      NO_PROXY: 'localhost',
      NODE_EXTRA_CA_CERTS: '/fixture/ca.pem',
      GITHUB_TOKEN: 'gh',
    });
  });
});

describe('the credits sidecar’s config', () => {
  it('enables the credits provider alone, points it at the relay with the boot’s key, and lists the models', () => {
    const config = openCodeCreditsConfig(RELAY, [model('m-chat', false), model('m-tools', true)]);
    expect(config).toEqual({
      enabled_providers: ['dorkos-credits'],
      model: `${CREDITS_PROVIDER_ID}/m-tools`,
      small_model: `${CREDITS_PROVIDER_ID}/m-tools`,
      provider: {
        [CREDITS_PROVIDER_ID]: {
          name: 'DorkOS credits',
          npm: '@ai-sdk/openai-compatible',
          options: { baseURL: RELAY.baseUrl, apiKey: RELAY.key, includeUsage: true },
          models: {
            'm-chat': {
              name: 'm-chat',
              tool_call: false,
              reasoning: false,
              limit: { context: 1000, output: 100 },
            },
            'm-tools': {
              name: 'm-tools',
              tool_call: true,
              reasoning: false,
              limit: { context: 1000, output: 100 },
            },
          },
        },
      },
    });
    expect(JSON.stringify(config)).not.toContain(TOKEN.token);
  });

  it('is the allow list alone with no relay grant or no models, so no provider can run', () => {
    expect(openCodeCreditsConfig(null, [model('m', true)])).toEqual({
      enabled_providers: [CREDITS_PROVIDER_ID],
    });
    expect(openCodeCreditsConfig(RELAY, [])).toEqual({
      enabled_providers: [CREDITS_PROVIDER_ID],
    });
  });
});

describe('which model a credits turn runs on', () => {
  const available = [model('a', false), model('b', true)].map((row) => ({
    ...row,
    protocols: ['openaiChat'],
  }));
  it('keeps the session’s model when it is a credits model', () => {
    expect(creditsModelFor(`${CREDITS_PROVIDER_ID}/a`, available)).toBe('a');
  });
  it('uses a default only for an unnamed choice and prefers exact variants', () => {
    expect(creditsModelFor('openrouter/some-model', available)).toBeNull();
    expect(creditsModelFor(`${CREDITS_PROVIDER_ID}/gone`, available)).toBeNull();
    expect(creditsModelFor('a[1m]', [...available, model('a[1m]', true)])).toBe('a[1m]');
    expect(creditsModelFor(undefined, available)).toBe('b');
    expect(creditsModelFor(undefined, [model('only', false)])).toBe('only');
    expect(creditsModelFor(undefined, [])).toBeNull();
  });
});

describe('planning the sidecar', () => {
  it('is the person’s own sign-in unless OpenCode’s choice is credits', async () => {
    __setCreditsStateForTests({ token: TOKEN });
    expect(await planOpenCodeSidecar()).toEqual(OPENCODE_OWN_PLAN);
    expect(await planOpenCodeTurn()).toEqual(OPENCODE_OWN_PLAN);
  });

  it('plans a sidecar that can pay for nothing on credits with no token, never the person’s own', async () => {
    choice.credits = true;
    const plan = await planOpenCodeSidecar();
    expect(plan).toEqual({ mode: 'credits', fingerprint: 'credits:none', models: [] });
  });

  it('refuses a credits turn with no live token, and one with no models', async () => {
    choice.credits = true;
    await expect(planOpenCodeTurn()).rejects.toMatchObject({
      code: 'credits_unavailable',
      reason: 'unreachable',
    });
    __setCreditsStateForTests({ token: TOKEN });
    await expect(planOpenCodeTurn()).rejects.toMatchObject({ reason: 'unreachable' });
    link.linked = false;
    await expect(planOpenCodeTurn()).rejects.toMatchObject({ reason: 'not-linked' });
  });

  it('plans no paying sidecar and refuses turns while the token does not list chat', async () => {
    choice.credits = true;
    __setCreditsStateForTests({ token: { ...TOKEN, served: undefined } });
    __setCreditsCatalogForTests([model('m', true)]);
    expect(await planOpenCodeSidecar()).toEqual({
      mode: 'credits',
      fingerprint: 'credits:none',
      models: [],
    });
    await expect(planOpenCodeTurn()).rejects.toMatchObject({ reason: 'not-supported' });
  });

  it('plans a credits turn on the models when credits can pay, and the plan holds no credential', async () => {
    choice.credits = true;
    __setCreditsStateForTests({ token: TOKEN });
    __setCreditsCatalogForTests([model('m', true)]);
    const plan = await planOpenCodeTurn();
    expect(plan).toEqual({ mode: 'credits', fingerprint: 'credits:m', models: [model('m', true)] });
    expect(JSON.stringify(plan)).not.toContain(TOKEN.token);
  });
});

describe('the credits model list OpenCode is handed (DOR-2636)', () => {
  it('is every listed model while the service says nothing about formats', async () => {
    choice.credits = true;
    __setCreditsStateForTests({ token: TOKEN });
    __setCreditsCatalogForTests([model('a', true), model('b', true)]);
    expect((await planOpenCodeTurn()).models.map((m) => m.id)).toEqual(['a', 'b']);
  });

  it('is only the models listed in its chat format once the service says', async () => {
    choice.credits = true;
    __setCreditsStateForTests({ token: TOKEN });
    __setCreditsCatalogForTests([
      { ...model('claude-only', true), protocols: ['anthropicMessages'] },
      { ...model('chat', true), protocols: ['openaiChat', 'a-format-added-later'] },
    ]);
    expect((await planOpenCodeTurn()).models.map((m) => m.id)).toEqual(['chat']);
  });

  it('refuses a turn when the service lists formats but none in chat', async () => {
    choice.credits = true;
    __setCreditsStateForTests({ token: TOKEN });
    __setCreditsCatalogForTests([
      { ...model('claude-only', true), protocols: ['anthropicMessages'] },
    ]);
    await expect(planOpenCodeTurn()).rejects.toMatchObject({ reason: 'unreachable' });
  });
});

describe('planning with nothing that can reach the cloud', () => {
  it('fails closed for a person who chose credits: a sidecar that pays for nothing, a refused turn', async () => {
    expect(await planSidecarWithoutCloud()).toEqual(OPENCODE_OWN_PLAN);
    expect(await planTurnWithoutCloud()).toEqual(OPENCODE_OWN_PLAN);
    choice.credits = true;
    expect(await planSidecarWithoutCloud()).toEqual({
      mode: 'credits',
      fingerprint: 'credits:none',
      models: [],
    });
    await expect(planTurnWithoutCloud()).rejects.toMatchObject({ reason: 'not-supported' });
  });
});
