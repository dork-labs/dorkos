import tokenFixture from '@dork-labs/cloud-api/fixtures/v1/inference/token-every-format.json' with { type: 'json' };
import { InferenceTokenSchema, type InferenceModel } from '@dork-labs/cloud-api';
import type { RuntimeCreditsProtocol } from '@dorkos/shared/agent-runtime';
import { describe, expect, it, vi } from 'vitest';
import { CHOSEN_BY_DORKOS } from '@dorkos/shared/runtime-connect';
import {
  chooseDoeCreditsInference,
  doeCreditsInUse,
  doeCreditsReady,
  listDoeCreditsModels,
  peekDoeCreditsPick,
  peekDoeMenuProtocol,
} from '../auto-model.js';
import { creditsFormatOf, creditsRefusalEvent } from '../../../core/cloud/credits-protocols.js';
import { resolveDoeInference } from '../credentials.js';

/** The stored credits settings `doeCreditsInUse` reads. */
const stored = vi.hoisted(() => ({
  settings: { defaults: {}, offer: 'none', agents: [], linkedTo: null } as {
    defaults: Record<string, { runsOn: string }>;
    offer: string;
    agents: string[];
    linkedTo: null;
  },
}));
vi.mock('../../../core/cloud/credits-defaults.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../core/cloud/credits-defaults.js')>()),
  readCreditsSettings: () => stored.settings,
}));

const everyFormat = InferenceTokenSchema.parse(tokenFixture);
const openaiOnly = InferenceTokenSchema.parse({
  ...tokenFixture,
  served: ['openaiChat', 'openaiResponses'],
});
const chatOnly = InferenceTokenSchema.parse({ ...tokenFixture, served: ['openaiChat'] });

function model(id: string, protocols: string[], recommendedOn: string[] = []): InferenceModel {
  return {
    id,
    displayName: `Name ${id}`,
    contextWindow: 200_000,
    maxOutputTokens: 16_000,
    supports: { tools: true, promptCaching: false, streaming: true, thinking: false },
    protocols,
    recommendedOn,
  };
}

/** A catalog: anthropic recommends `a-best`, responses `r-best`, chat `c-best`. */
const CATALOG = [
  model('a-other', ['anthropicMessages']),
  model('a-best', ['anthropicMessages'], ['anthropicMessages']),
  model('r-best', ['openaiResponses', 'openaiChat'], ['openaiResponses']),
  model('c-best', ['openaiChat'], ['openaiChat']),
  model('c-only', ['openaiChat']),
];
/** The catalog as `creditsModelsFor` answers it: filtered by format. */
function inFormat(catalog: readonly InferenceModel[]) {
  return (protocol: RuntimeCreditsProtocol) =>
    catalog.filter((m) => m.protocols?.includes(creditsFormatOf(protocol)));
}
const asyncInFormat = (catalog: readonly InferenceModel[]) => {
  const read = inFormat(catalog);
  return async (protocol: RuntimeCreditsProtocol) => read(protocol);
};
/** Serves any model on the format's list, the way the shared rule does once filtered. */
const launchModel = vi.fn(
  async (capabilities: { credits?: { protocol: RuntimeCreditsProtocol } }, requested?: string) => {
    const served = inFormat(CATALOG)(capabilities.credits!.protocol).some(
      (m) => m.id === requested
    );
    return served
      ? ({ kind: 'as-named', model: requested } as const)
      : ({ kind: 'replaced', model: 'x', from: requested!, toName: 'x' } as const);
  }
);

describe('DorkOS picks the model', () => {
  it('freezes the recommended model of the first served format in preference order', async () => {
    const choice = await chooseDoeCreditsInference([], {
      token: async () => everyFormat,
      models: asyncInFormat(CATALOG),
      launchModel,
    });
    expect(choice).toEqual({
      inference: {
        source: 'dorkos-credits',
        provider: 'dorkos',
        protocol: 'anthropic-messages',
        endpoint: everyFormat.endpoints.anthropicMessages,
        model: 'a-best',
        contextWindow: 200_000,
        maxOutputTokens: 16_000,
      },
    });
  });

  it('skips formats the token does not serve: responses before chat completions', async () => {
    const responses = await chooseDoeCreditsInference([], {
      token: async () => openaiOnly,
      models: asyncInFormat(CATALOG),
      launchModel,
    });
    expect(responses.inference).toMatchObject({ protocol: 'openai-responses', model: 'r-best' });
    const chat = await chooseDoeCreditsInference([], {
      token: async () => chatOnly,
      models: asyncInFormat(CATALOG),
      launchModel,
    });
    expect(chat.inference).toMatchObject({
      protocol: 'openai-chat-completions',
      model: 'c-best',
      endpoint: chatOnly.endpoints.openaiChat,
    });
  });

  it('keeps a model the person chose when credits serve it, in the format that serves it', async () => {
    const choice = await chooseDoeCreditsInference(['c-only'], {
      token: async () => everyFormat,
      models: asyncInFormat(CATALOG),
      launchModel,
    });
    expect(choice.inference).toMatchObject({
      protocol: 'openai-chat-completions',
      model: 'c-only',
    });
    expect(choice.replaced).toBeUndefined();
  });

  it('runs the pick instead of a model credits do not serve, and says which it replaced', async () => {
    const choice = await chooseDoeCreditsInference(['gone'], {
      token: async () => everyFormat,
      models: asyncInFormat(CATALOG),
      launchModel,
    });
    expect(choice.inference.model).toBe('a-best');
    expect(choice.replaced).toEqual({ from: 'gone', fromName: 'gone', toName: 'Name a-best' });
  });

  it.each([
    ['orchard', 'orchard[1m]'],
    ['orchard[1m]', 'orchard'],
  ])('keeps %s and its limits even when %s is listed first', async (requested, first) => {
    const limits = { contextWindow: 32000, maxOutputTokens: 4000 };
    const catalog = [
      model(first, ['openaiChat']),
      { ...model(requested, ['openaiChat']), ...limits },
    ];
    const choice = await chooseDoeCreditsInference([requested], {
      token: async () => chatOnly,
      models: asyncInFormat(catalog),
      launchModel: async () => ({ kind: 'as-named', model: requested }),
    });
    expect(choice.replaced).toBeUndefined();
    expect(choice.inference).toMatchObject({ model: requested, ...limits });
    const descriptor = await resolveDoeInference(choice.inference, {
      creditsModels: async () => catalog,
      credits: async (protocol) => ({
        protocol,
        baseUrl: chatOnly.endpoints.openaiChat!,
        token: chatOnly.token,
        tokenId: chatOnly.tokenId,
        expiresAt: chatOnly.expiresAt,
      }),
    });
    expect(descriptor).toMatchObject({ id: requested, payer: 'dorkos-credits', ...limits });
  });

  it('keeps the exact menu choice across served formats before using a base match', async () => {
    const catalog = [
      model('orchard', ['anthropicMessages']),
      model('orchard[1m]', ['openaiChat'], ['openaiChat']),
    ];
    const models = asyncInFormat(catalog);
    const menu = await listDoeCreditsModels({
      token: () => everyFormat,
      catalog: async () => ({ models: catalog, fresh: true }),
    });
    expect(menu[0]?.value).toBe('orchard[1m]');
    const choose = (...candidates: string[]) =>
      chooseDoeCreditsInference(candidates, {
        token: async () => everyFormat,
        models,
        launchModel: async (_, id) => ({ kind: 'as-named', model: id }),
      });
    expect((await choose(menu[0]!.value)).inference).toMatchObject({
      protocol: 'openai-chat-completions',
      model: 'orchard[1m]',
      endpoint: everyFormat.endpoints.openaiChat,
    });
    expect((await choose('orchard[old]', 'orchard[1m]')).inference).toMatchObject({
      protocol: 'anthropic-messages',
      model: 'orchard',
    });
  });

  it('matches a variant id by its base model, and freezes the catalog id', async () => {
    const choice = await chooseDoeCreditsInference(['c-only[1m]'], {
      token: async () => everyFormat,
      models: asyncInFormat(CATALOG),
      launchModel: async () => ({ kind: 'as-named', model: 'c-only[1m]' }),
    });
    expect(choice.inference).toMatchObject({
      protocol: 'openai-chat-completions',
      model: 'c-only',
    });
    expect(choice.replaced).toBeUndefined();
  });

  it('takes the first served candidate, and says which model it stood in for', async () => {
    const choice = await chooseDoeCreditsInference(['gone', 'also-gone', 'a-other'], {
      token: async () => everyFormat,
      models: asyncInFormat(CATALOG),
      launchModel,
    });
    expect(choice.inference.model).toBe('a-other');
    expect(choice.replaced).toEqual({ from: 'gone', fromName: 'gone', toName: 'Name a-other' });
  });

  it('names a replaced model by its catalog name when a format lists it', async () => {
    // Listed only in a format this token does not serve.
    const choice = await chooseDoeCreditsInference(['r-best'], {
      token: async () =>
        InferenceTokenSchema.parse({ ...tokenFixture, served: ['anthropicMessages'] }),
      models: asyncInFormat(CATALOG),
      launchModel,
    });
    expect(choice.replaced).toEqual({
      from: 'r-best',
      fromName: 'Name r-best',
      toName: 'Name a-best',
    });
  });

  it('asks for a model when credits offer a choice without a recommendation', async () => {
    const unrecommended = CATALOG.map((m) => ({ ...m, recommendedOn: [] }));
    const deps = {
      token: async () => everyFormat,
      models: asyncInFormat(unrecommended),
      launchModel,
    };
    const refusal = await chooseDoeCreditsInference([], deps).catch(creditsRefusalEvent);
    expect(refusal).toMatchObject({
      type: 'error',
      data: {
        category: 'model_unavailable',
        code: 'credits_model_choice_required',
        reason: 'no-recommendation',
        message: expect.stringContaining('Choose a model'),
      },
    });
    const options = await listDoeCreditsModels({
      token: () => everyFormat,
      catalog: async () => ({ models: unrecommended, fresh: true }),
    });
    expect(options.map((option) => option.value)).toEqual(['a-other', 'a-best']);
    expect(options.some((option) => option.isDefault)).toBe(false);
    await expect(chooseDoeCreditsInference([options[1]!.value], deps)).resolves.toMatchObject({
      inference: { source: 'dorkos-credits', model: 'a-best' },
    });
  });

  it('does not offer a pick for models outside the served formats', async () => {
    await expect(
      chooseDoeCreditsInference([], {
        token: async () => everyFormat,
        models: async () => [{ ...CATALOG[0]!, protocols: undefined }],
        launchModel,
      })
    ).rejects.toMatchObject({ code: 'credits_unavailable', reason: 'no-models' });
    // A recommendation only in a format the token does not serve is no match either.
    await expect(
      chooseDoeCreditsInference([], {
        token: async () => chatOnly,
        models: asyncInFormat([model('a-best', ['anthropicMessages'], ['anthropicMessages'])]),
        launchModel,
      })
    ).rejects.toMatchObject({ reason: 'no-models' });
  });

  it('uses the menu format for validation even when the token serves only OpenAI formats', async () => {
    const models = [model('r-only', ['openaiResponses']), model('chat', ['openaiChat'])];
    const cached = { linked: () => true, token: () => openaiOnly, models: inFormat(models) };
    const menu = await listDoeCreditsModels({
      token: cached.token,
      catalog: async () => ({ models, fresh: true }),
    });
    expect(menu.map((option) => option.value)).toEqual(['r-only']);
    expect(peekDoeMenuProtocol(cached)).toBe('openai-responses');
    expect(peekDoeCreditsPick(cached)).toBeNull();
    expect(peekDoeMenuProtocol({ ...cached, linked: () => false })).toBeUndefined();
    expect(
      peekDoeMenuProtocol({
        ...cached,
        models: inFormat([models[0]!, model('best', ['openaiChat'], ['openaiChat'])]),
      })
    ).toBe('openai-chat-completions');
  });

  it.each(['unverified', 'as-named'] as const)(
    'preserves a missing %s choice ahead of lower defaults',
    async (kind) => {
      await expect(
        chooseDoeCreditsInference(['missing', 'a-best'], {
          token: async () => everyFormat,
          models: asyncInFormat(CATALOG),
          launchModel: async (_, requested) =>
            requested === 'missing' && kind === 'unverified'
              ? { kind }
              : { kind: 'as-named', model: requested },
        })
      ).rejects.toMatchObject({ reason: 'model-unverified' });
    }
  );

  it('peeks the same pick from held state without any request', () => {
    const models = vi.fn(inFormat(CATALOG));
    expect(
      peekDoeCreditsPick({ linked: () => true, token: () => openaiOnly, models })?.model.id
    ).toBe('r-best');
    expect(
      peekDoeCreditsPick({ linked: () => false, token: () => everyFormat, models })
    ).toBeNull();
    // No token yet reads like the model list: the Anthropic format only.
    expect(peekDoeCreditsPick({ linked: () => true, token: () => null, models })?.model.id).toBe(
      'a-best'
    );
    expect(
      peekDoeCreditsPick({ linked: () => true, token: () => everyFormat, models: () => [] })
    ).toBeNull();
  });

  it('lists the picked format with the pick first, described as chosen by DorkOS', async () => {
    const options = await listDoeCreditsModels({
      token: () => everyFormat,
      catalog: async () => ({ models: CATALOG, fresh: true }),
    });
    expect(options.map((o) => [o.value, o.description, o.isDefault ?? false])).toEqual([
      ['a-best', CHOSEN_BY_DORKOS, true],
      ['a-other', '', false],
    ]);
    expect(options.every((o) => o.paidFromCredits)).toBe(true);
    expect(options.some((o) => o.creditsListOutOfDate)).toBe(false);
  });

  it.each([true, false])(
    'keeps the stale warning with a later recommendation = %s',
    async (pick) => {
      const models = [
        model('apple', ['anthropicMessages']),
        model('pear', ['openaiChat'], pick ? ['openaiChat'] : []),
      ];
      const catalog = vi.fn(async () => ({ models, fresh: false }));
      const options = await listDoeCreditsModels({ token: () => everyFormat, catalog });
      expect(catalog).toHaveBeenCalledOnce();
      expect(options.map((o) => [o.value, o.creditsListOutOfDate, !!o.isDefault])).toEqual([
        [pick ? 'pear' : 'apple', true, pick],
      ]);
    }
  );

  it('reads as ready on credits with no token yet, and needs a pick once one is held', () => {
    const base = { inUse: () => true, linked: () => true, models: inFormat(CATALOG) };
    expect(doeCreditsReady({ ...base, token: () => null, models: () => [] })).toBe(true);
    expect(doeCreditsReady({ ...base, token: () => everyFormat })).toBe(true);
    // A token before any catalog read: nothing to decide by yet, so not "missing".
    expect(doeCreditsReady({ ...base, token: () => everyFormat, models: () => [] })).toBe(true);
    // A catalog that names no recommended model in a served format is not ready.
    const unrecommended = CATALOG.map((m) => ({ ...m, recommendedOn: [] }));
    expect(
      doeCreditsReady({ ...base, token: () => everyFormat, models: inFormat(unrecommended) })
    ).toBe(false);
    expect(doeCreditsReady({ ...base, inUse: () => false, token: () => everyFormat })).toBe(false);
    expect(doeCreditsReady({ ...base, linked: () => false, token: () => null })).toBe(false);
  });

  it('counts credits in use only when DorkOS itself defaults to them, not any agent', () => {
    // A Claude Code agent allowed onto credits says nothing about DorkOS.
    stored.settings = { defaults: {}, offer: 'none', agents: ['claude-agent'], linkedTo: null };
    expect(doeCreditsInUse()).toBe(false);
    expect(doeCreditsReady({ linked: () => true, token: () => null })).toBe(false);
    stored.settings = {
      defaults: { doe: { runsOn: 'credits' } },
      offer: 'none',
      agents: [],
      linkedTo: null,
    };
    expect(doeCreditsInUse()).toBe(true);
    expect(doeCreditsReady({ linked: () => true, token: () => null })).toBe(true);
  });
});
