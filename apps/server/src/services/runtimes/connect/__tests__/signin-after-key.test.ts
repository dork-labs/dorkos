/**
 * A saved key ends the "sign-in stopped working" warnings it answers, and only
 * those. Driven through a real watched turn and the real save functions; only
 * the key check's network and the stores are doubles.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { UserConfigSchema, type UserConfig } from '@dorkos/shared/config-schema';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  isSigninFailing,
  resetSigninEpisodes,
  setRuntimeSigninSink,
  setSigninRecheck,
  watchRuntimeSignin,
  type RuntimeSigninEvent,
} from '../../../telemetry/index.js';
import { accountSigninState } from '../../../telemetry/account-signin-state.js';
import { creditsClaudeRoot } from '../../claude-code/credits-root.js';
import { storeProviderCredential, storeRuntimeCredential } from '../credentials.js';
import type { ConfigReadWrite } from '../persist-provider-credential.js';

const WORK = '/accounts/work';
const SPARE = '/accounts/spare';
const KEY = 'sk-made-up';
const WINDOW_MS = 1_000;

let told: RuntimeSigninEvent[];

beforeEach(() => {
  vi.useFakeTimers();
  resetSigninEpisodes();
  told = [];
  setRuntimeSigninSink((event) => told.push(event));
  setSigninRecheck(null, WINDOW_MS);
});

afterEach(() => {
  setRuntimeSigninSink(null);
  setSigninRecheck(null);
  resetSigninEpisodes();
  vi.useRealTimers();
});

async function* refusedTurn(): AsyncGenerator<StreamEvent> {
  yield {
    type: 'error',
    data: { message: 'Sign in again.', code: 'authentication_failed', category: 'auth_error' },
  } as StreamEvent;
}

/** One turn refused on an account. Twice in a row says it at once. */
async function refuse(runtimeType: string, account?: string): Promise<void> {
  const runtime = new FakeAgentRuntime(runtimeType);
  runtime.withScenarios([refusedTurn]);
  runtime.getSessionAccount = () => account;
  for await (const _ of watchRuntimeSignin(runtime).sendMessage('sess', 'hi'));
}

/** A warning a person has been told about. */
async function warn(runtimeType: string, account?: string): Promise<void> {
  await refuse(runtimeType, account);
  await refuse(runtimeType, account);
}

/** Stores and a config good enough for a save, with the key check answering `ok`. */
function seams({ ok = true, onCredits = false, providers = {}, opencode = {} } = {}) {
  const state = {
    providers: { ...providers },
    runtimes: UserConfigSchema.shape.runtimes.parse(undefined),
  } as unknown as UserConfig;
  state.runtimes = { ...state.runtimes, opencode: { ...state.runtimes.opencode, ...opencode } };
  const config: ConfigReadWrite = {
    get: (key) => state[key],
    set: ((key: keyof UserConfig, value: never) => {
      state[key] = value;
    }) as ConfigReadWrite['set'],
  };
  return {
    config,
    store: {
      put: async (name: string) => `file:${name}`,
      get: async () => null,
      delete: async () => {},
    },
    credentials: {
      resolve: async (ref: string) =>
        ref === 'file:anthropic'
          ? { ok: true as const, secret: KEY }
          : { ok: false as const, reason: 'unresolved' as const, ref, message: 'Nothing saved.' },
    },
    recycleSidecar: () => {},
    runsOnCredits: () => onCredits,
    checkKey: async () =>
      ok
        ? { ok: true as const }
        : { ok: false as const, reason: 'rejected' as const, message: 'Not accepted.' },
  };
}

const recovered = () => told.filter((event) => event.edge === 'recovered');

describe("a key saved in Claude's own form", () => {
  it('ends every account warning and leaves each account signed out', async () => {
    await warn('claude-code', WORK);
    await warn('claude-code', SPARE);
    const since = told.map((event) => event.since);

    await storeRuntimeCredential('claude-code', KEY, seams());

    expect(recovered()).toEqual([
      {
        runtime: 'claude-code',
        accountRoot: WORK,
        edge: 'recovered',
        since: since[0],
        cause: 'key',
      },
      {
        runtime: 'claude-code',
        accountRoot: SPARE,
        edge: 'recovered',
        since: since[1],
        cause: 'key',
      },
    ]);
    expect(isSigninFailing('claude-code')).toBe(false);
    expect(accountSigninState('claude-code', WORK)).toBe('signed-out');
    expect(accountSigninState('claude-code', SPARE)).toBe('signed-out');
  });

  it('keeps a warning on the DorkOS credits folder, which never gets the key', async () => {
    await warn('claude-code', creditsClaudeRoot());
    await storeRuntimeCredential('claude-code', KEY, seams());
    expect(recovered()).toEqual([]);
    expect(isSigninFailing('claude-code', creditsClaudeRoot())).toBe(true);
  });

  it('keeps a warning that names no account', async () => {
    await warn('claude-code', undefined);
    await warn('claude-code', WORK);
    await storeRuntimeCredential('claude-code', KEY, seams());
    expect(recovered().map((event) => event.accountRoot)).toEqual([WORK]);
    expect(isSigninFailing('claude-code')).toBe(true);
  });

  it('drops a failure nobody was told about, and its timer never speaks', async () => {
    await refuse('claude-code', WORK);
    await storeRuntimeCredential('claude-code', KEY, seams());
    await vi.advanceTimersByTimeAsync(WINDOW_MS * 2);
    expect(told).toEqual([]);
  });

  it('warns again, as a new episode, when a chat is refused after the save', async () => {
    await warn('claude-code', WORK);
    await storeRuntimeCredential('claude-code', KEY, seams());
    await vi.advanceTimersByTimeAsync(5);
    await warn('claude-code', WORK);
    expect(told.map((event) => event.edge)).toEqual(['failing', 'recovered', 'failing']);
    expect(told[2]!.since).not.toBe(told[0]!.since);
  });

  it('ends nothing when the key is refused', async () => {
    await warn('claude-code', WORK);
    await expect(
      storeRuntimeCredential('claude-code', KEY, seams({ ok: false }))
    ).rejects.toThrow();
    expect(recovered()).toEqual([]);
  });
});

describe('a key saved for OpenCode', () => {
  beforeEach(async () => {
    await warn('opencode');
    await warn('claude-code', WORK);
  });
  const ended = () => recovered().map((event) => event.runtime);

  it.each([undefined, null, '', 'https://api.anthropic.com', 'https://api.anthropic.com/'])(
    "ends Claude's warning too for an Anthropic key checked at %j",
    async (baseURL) => {
      await storeProviderCredential({ providerId: 'anthropic', secret: KEY, baseURL }, seams());
      expect(ended()).toEqual(['opencode', 'claude-code']);
      expect(accountSigninState('opencode', undefined)).toBe('signed-in');
      expect(accountSigninState('claude-code', WORK)).toBe('signed-out');
    }
  );

  it('ends neither for an Anthropic key checked at a custom address', async () => {
    await storeProviderCredential(
      { providerId: 'anthropic', secret: KEY, baseURL: 'https://proxy.example.com' },
      seams()
    );
    expect(ended()).toEqual([]);
  });

  it('ends neither for a kept Anthropic key whose saved address is custom', async () => {
    const opencode = { provider: 'anthropic', baseURL: 'https://proxy.example.com' };
    await storeProviderCredential(
      { providerId: 'anthropic', secret: '', baseURL: null },
      seams({ providers: { anthropic: 'file:anthropic' }, opencode })
    );
    expect(ended()).toEqual([]);
  });

  it("ends only OpenCode's for another service, custom address or not", async () => {
    await storeProviderCredential(
      { providerId: 'openai', secret: KEY, baseURL: 'https://proxy.example.com/v1' },
      seams()
    );
    expect(ended()).toEqual(['opencode']);
  });

  it('ends nothing when the key is refused', async () => {
    await expect(
      storeProviderCredential({ providerId: 'anthropic', secret: KEY }, seams({ ok: false }))
    ).rejects.toThrow();
    expect(ended()).toEqual([]);
  });

  it('ends nothing when the saved key can no longer be read', async () => {
    await expect(
      storeProviderCredential(
        { providerId: 'openai', secret: '' },
        seams({ providers: { openai: 'file:gone' } })
      )
    ).rejects.toThrow();
    expect(ended()).toEqual([]);
  });

  it("keeps OpenCode's while OpenCode runs on DorkOS credits", async () => {
    await storeProviderCredential(
      { providerId: 'openai', secret: KEY },
      seams({ onCredits: true })
    );
    expect(ended()).toEqual([]);
  });
});
