import { USER_CONFIG_DEFAULTS } from '@dorkos/shared/config-schema';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  handleConfigEdit,
  handleConfigGet,
  handleConfigSet,
  handleConfigReset,
  handleConfigValidate,
  handleConfigCommand,
} from '../config-commands.js';
import type { ConfigStore } from '../config-commands.js';
import { terminalAuthority, terminalWriteFields, type CliConfigWriter } from '../config-write.js';
import type {
  ConfigWriteAuthority,
  GuardedConfigWriteResult,
} from '../../server/services/core/operator/config-write.js';
import type { UserConfig } from '@dorkos/shared/config-schema';

const MOCK_CONFIG: UserConfig = {
  version: 1,
  server: { port: 4242, cwd: null, boundary: null, open: true },
  tunnel: {
    enabled: false,
    domain: null,
    authtoken: null,
    auth: null,
  },
  ui: { theme: 'system', dismissedUpgradeVersions: [] },
} as unknown as UserConfig;

function createMockStore(overrides?: Partial<UserConfig>): ConfigStore {
  const config = overrides ? { ...MOCK_CONFIG, ...overrides } : { ...MOCK_CONFIG };
  return {
    getAll: vi.fn(() => config),
    getDot: vi.fn((key: string) => {
      const parts = key.split('.');
      let current: unknown = config;
      for (const part of parts) {
        if (current === null || typeof current !== 'object') return undefined;
        current = (current as Record<string, unknown>)[part];
      }
      return current;
    }),
    setDot: vi.fn((key: string) => {
      if (key === 'tunnel.authtoken' || key === 'tunnel.auth') {
        return {
          warning: `'${key}' contains sensitive data. Consider using environment variables instead.`,
        };
      }
      return {};
    }),
    reset: vi.fn(),
    validate: vi.fn(() => ({ valid: true })),
    path: '/tmp/.dork/config.json',
  };
}

/**
 * A stand-in for the server's guarded config write, which the CLI can only reach
 * through a specifier esbuild rewrites at bundle time — from source there is no
 * module to import. Defaults to a write that succeeded and changed nothing.
 */
function createMockWriter(outcome?: {
  warnings?: string[];
  refusal?: {
    status: number;
    code: string;
    error: string;
    message: string;
    paths: string[];
  };
  invalid?: { error: string; details?: string[] };
}): CliConfigWriter & { guarded: ReturnType<typeof vi.fn> } {
  const result = outcome?.refusal
    ? { ok: false as const, kind: 'refused' as const, refusal: outcome.refusal }
    : outcome?.invalid
      ? {
          ok: false as const,
          kind: 'invalid' as const,
          error: outcome.invalid.error,
          ...(outcome.invalid.details && { details: outcome.invalid.details }),
        }
      : {
          ok: true as const,
          config: MOCK_CONFIG,
          warnings: outcome?.warnings ?? [],
        };
  return {
    guarded: vi.fn(
      async (_patch: Record<string, unknown>, _source: string, _fromAgentShell: boolean) =>
        result as GuardedConfigWriteResult
    ),
    // The real answer is the server's (`operator-only-refusal.test.ts`): one plain preference here.
    agentMayReset: vi.fn(async (key: string | undefined) => key === 'server.port'),
    record: vi.fn(async () => {}),
  };
}

describe('handleConfigGet', () => {
  it('exits with code 1 for unknown key', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    const store = createMockStore();
    expect(() => handleConfigGet(store, 'nonexistent')).toThrow('exit');
    expect(exitSpy).toHaveBeenCalledWith(1);
    spy.mockRestore();
    exitSpy.mockRestore();
  });

  it('says a usage-data channel with no stored value is not set, instead of unknown', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    handleConfigGet(createMockStore(), 'telemetry.usage');
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^not set/));
    log.mockRestore();
  });
});

describe('handleConfigSet', () => {
  // A person's terminal, even when the suite itself runs inside an agent's shell.
  beforeEach(() => {
    vi.stubEnv('DORKOS_AGENT_TOKEN', '');
    vi.stubEnv('DORKOS_SESSION_ID', '');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('sends a write from an agent’s shell as the agent’s, so it cannot raise the chat cap', async () => {
    // Purpose: fails if an agent's shell counts as a person and raises runtimes.maxAgentChats.
    vi.stubEnv('DORKOS_AGENT_TOKEN', 'made-up-agent-token');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const writer = createMockWriter();
    await handleConfigSet(createMockStore(), 'server.port', '8080', writer);
    expect(writer.guarded).toHaveBeenCalledWith(
      { server: { port: 8080 } },
      'dorkos config set',
      true
    );
    vi.restoreAllMocks();
  });

  it('sends the write through the guarded step, as a patch, not straight to the store', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const store = createMockStore();
    const writer = createMockWriter();
    await handleConfigSet(store, 'server.port', '8080', writer);
    // The point of DOR-1247: `setDot` is no longer the write path, because it
    // was the one that ran no policy, no consent door and left no log line.
    expect(store.setDot).not.toHaveBeenCalled();
    expect(writer.guarded).toHaveBeenCalledWith(
      { server: { port: 8080 } },
      'dorkos config set',
      false
    );
    expect(logSpy).toHaveBeenCalledWith('Set server.port = 4242');
    logSpy.mockRestore();
  });

  it('refuses to address one item of a list, and says where to do it instead', async () => {
    // A patch REPLACES a list rather than reaching into it, so there is no patch
    // that means "element 0". Sent anyway it came back as "expected array,
    // received object", which reads like a bad value rather than a thing this
    // command cannot do.
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    const store = createMockStore();
    const writer = createMockWriter();

    await expect(
      handleConfigSet(store, 'ui.dismissedUpgradeVersions.0', '1.2.3', writer)
    ).rejects.toThrow('exit');

    expect(errorSpy.mock.calls[0][0]).toBe(
      'Cannot set one item of a list: ui.dismissedUpgradeVersions.0'
    );
    expect(errorSpy.mock.calls[1][0]).toContain('dorkos config edit');
    // Refused before anything was attempted, so no write was even proposed.
    expect(writer.guarded).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('keeps a literal dot in a key instead of splitting it into two settings', async () => {
    // The record-shaped sections take caller-chosen keys, and `dot-prop` (which
    // the store used to be handed the whole path) reads `\\.` as one. Building a
    // patch object with a naive split would quietly write `{ 'a': { 'b': … } }`.
    const store = createMockStore();
    // The mock store splits on every dot, so stand in for the real one's answer
    // to the post-write existence check; the patch shape is what is under test.
    (store.getDot as ReturnType<typeof vi.fn>).mockReturnValue('ref');
    const writer = createMockWriter();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await handleConfigSet(store, 'providers.my\\.provider', 'ref', writer);
    expect(writer.guarded).toHaveBeenCalledWith(
      { providers: { 'my.provider': 'ref' } },
      'dorkos config set',
      false
    );
    vi.restoreAllMocks();
  });

  it('warns on sensitive key', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = createMockStore();
    const writer = createMockWriter({
      warnings: [
        "'tunnel.authtoken' contains sensitive data. Consider using environment variables instead.",
      ],
    });
    await handleConfigSet(store, 'tunnel.authtoken', 'my-token', writer);
    expect(warnSpy).toHaveBeenCalled();
    expect(warnSpy.mock.calls[0][0]).toContain('sensitive data');
    logSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('prints the refusal and writes nothing when the guarded step says no', async () => {
    // The CLI has to show the server's own sentence — a refusal worded
    // differently in the terminal teaches people they are two different rules.
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    const store = createMockStore();
    const writer = createMockWriter({
      refusal: {
        status: 403,
        code: 'OPERATOR_ONLY',
        error: 'Only you can change this setting.',
        message: 'Only you can change this setting.',
        paths: ['auth.enabled'],
      },
    });

    await expect(handleConfigSet(store, 'auth.enabled', 'false', writer)).rejects.toThrow('exit');

    expect(errorSpy.mock.calls[0][0]).toContain('Only you can change this setting.');
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).not.toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(1);
    vi.restoreAllMocks();
  });

  it('says a setting does not exist rather than claiming it was set', async () => {
    // Zod drops what the schema does not declare, so the guarded write lands
    // nothing and `getDot` still reports undefined. The old path wrote the key
    // into the file and printed `Set …`, which is a lie a person then acts on.
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    const store = createMockStore();
    const writer = createMockWriter();

    await expect(handleConfigSet(store, 'bogus.key', '1', writer)).rejects.toThrow('exit');

    expect(errorSpy.mock.calls[0][0]).toBe('Unknown config key: bogus.key');
    expect(logSpy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('reports a value the schema refuses instead of storing it', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    const store = createMockStore();
    const writer = createMockWriter({
      invalid: { error: 'Validation failed', details: ['server.port: expected number'] },
    });

    await expect(handleConfigSet(store, 'server.port', 'notanumber', writer)).rejects.toThrow(
      'exit'
    );

    expect(errorSpy.mock.calls[0][0]).toBe('Cannot set server.port: Validation failed');
    expect(errorSpy.mock.calls[1][0]).toContain('server.port: expected number');
    expect(logSpy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe('the retired Full-autonomy acknowledgement (DOR-2739)', () => {
  it('writes a Full autonomy default straight through, with nothing to acknowledge first', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const store = createMockStore({
      runtimes: { ...USER_CONFIG_DEFAULTS.runtimes, defaultTrustStop: 'autonomy' },
    });
    const writer = createMockWriter();

    await handleConfigSet(store, 'runtimes.defaultTrustStop', 'autonomy', writer);

    expect(writer.guarded).toHaveBeenCalledTimes(1);
    const [patch] = vi.mocked(writer.guarded).mock.calls[0]!;
    expect(patch).toEqual({ runtimes: { defaultTrustStop: 'autonomy' } });
    vi.restoreAllMocks();
  });
});

describe('handleConfigReset', () => {
  beforeEach(() => {
    vi.stubEnv('DORKOS_AGENT_TOKEN', '');
    vi.stubEnv('DORKOS_SESSION_ID', '');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('resets all settings', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const store = createMockStore();
    await handleConfigReset(store, undefined, createMockWriter());
    expect(store.reset).toHaveBeenCalledWith();
    spy.mockRestore();
  });

  it('resets specific key', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const store = createMockStore();
    await handleConfigReset(store, 'server.port', createMockWriter());
    expect(store.reset).toHaveBeenCalledWith('server.port');
    spy.mockRestore();
  });

  it('lets an agent’s shell reset only what an agent may write', async () => {
    // Purpose: fails if an agent's shell can put a person's settings back to their defaults.
    // A Doe or OpenCode turn's shell: a session id, no agent token.
    vi.stubEnv('DORKOS_SESSION_ID', 'made-up-chat');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    const store = createMockStore();
    const writer = createMockWriter();
    for (const key of [undefined, 'permissions', 'runtimes']) {
      await expect(handleConfigReset(store, key, writer)).rejects.toThrow('exit');
    }
    expect(store.reset).not.toHaveBeenCalled();
    await expect(handleConfigEdit(store, writer)).rejects.toThrow('exit');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await handleConfigReset(store, 'server.port', writer);
    expect(store.reset).toHaveBeenCalledWith('server.port');
    vi.restoreAllMocks();
  });

  it('writes with an agent’s authority from an agent’s shell, and the owner’s from a person’s', () => {
    // Purpose: fails if an agent's shell writes settings with the owner's authority.
    const person: ConfigWriteAuthority = { refuseOperatorOnly: () => undefined };
    const agent: ConfigWriteAuthority = { refuseOperatorOnly: () => undefined };
    expect(terminalAuthority(true, { person, agent })).toBe(agent);
    expect(terminalAuthority(false, { person, agent })).toBe(person);
  });
});

describe('handleConfigValidate', () => {
  it('exits 1 for invalid config', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    const store = createMockStore();
    vi.mocked(store.validate).mockReturnValue({
      valid: false,
      errors: ['server.port: Expected number, received string'],
    });
    expect(() => handleConfigValidate(store)).toThrow('exit');
    expect(exitSpy).toHaveBeenCalledWith(1);
    spy.mockRestore();
    exitSpy.mockRestore();
  });

  it('names a setting a newer version wrote, and still exits 0 (DOR-1227)', () => {
    // The file is fine and DorkOS started; telling somebody "validation failed"
    // here is what sends them off to delete it. But it must not be silent —
    // `auth.enabled` decides whether the login gate is on.
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    const store = createMockStore();
    vi.mocked(store.validate).mockReturnValue({
      valid: true,
      warnings: ['auth.enabled: "sso" (using false)'],
    });

    expect(() => handleConfigValidate(store)).toThrow('exit');

    expect(exitSpy).toHaveBeenCalledWith(0);
    const printed = spy.mock.calls.map((call) => String(call[0])).join('\n');
    expect(printed).toContain('Config is valid');
    expect(printed).toContain('auth.enabled: "sso" (using false)');
    expect(printed).toContain('newer version of DorkOS');
    spy.mockRestore();
    exitSpy.mockRestore();
  });
});

describe('handleConfigCommand', () => {
  beforeEach(() => {
    vi.stubEnv('DORKOS_AGENT_TOKEN', '');
    vi.stubEnv('DORKOS_SESSION_ID', '');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('routes set through the guarded writer it was handed', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const store = createMockStore();
    const writer = createMockWriter();
    await handleConfigCommand(store, ['set', 'ui.theme', 'dark'], writer);
    expect(writer.guarded).toHaveBeenCalledWith(
      { ui: { theme: 'dark' } },
      'dorkos config set',
      false
    );
    spy.mockRestore();
  });

  it.each(['__proto__.ui.theme', 'ui.constructor', 'prototype.theme'])(
    'treats %s as a setting DorkOS does not have',
    async (key) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exit');
      });
      const store = createMockStore();
      const writer = createMockWriter();
      await expect(handleConfigCommand(store, ['set', key, 'dark'], writer)).rejects.toThrow(
        'exit'
      );
      await expect(handleConfigCommand(store, ['reset', key], writer)).rejects.toThrow('exit');
      expect(error).toHaveBeenCalledWith(`Unknown config key: ${key}`);
      expect(writer.guarded).not.toHaveBeenCalled();
      expect(writer.record).not.toHaveBeenCalled();
      error.mockRestore();
      exit.mockRestore();
    }
  );
});

describe('terminalWriteFields', () => {
  it('makes an agent’s shell write the agent’s door, and a person’s terminal not', () => {
    // Purpose: fails if the production writer stops sending `agentTurn` for an agent's shell.
    expect(terminalWriteFields(true)).toEqual({
      writer: { kind: 'agent', agentName: null },
      agentTurn: {},
    });
    expect(terminalWriteFields(false)).toEqual({ writer: { kind: 'unattributed' } });
  });
});
