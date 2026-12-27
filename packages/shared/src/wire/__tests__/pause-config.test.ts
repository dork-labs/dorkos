/**
 * Pause, resume and the config notice on the wire (spec
 * `space-computer-contract` §5.8, step W19). Proof O16: no field of the
 * config view can carry a credential, a sign-in or a key, and a view built
 * from a config holding all three holds none of them. Each frame round-trips
 * through what the computer decodes, and an answer is read only in its own shape.
 */
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { HomeToAgentComputerFrameSchema } from '../reads.js';
import {
  ComputerConfigViewSchema,
  computerConfigViewOf,
  encodePauseConfigFrame,
  parseAgentPauseAnswer,
  parseConfigChangedAnswer,
  type AgentPauseRequest,
  type ComputerConfigSource,
  type ConfigChangedRequest,
} from '../pause-config.js';

const ID = 'c01KJXYKJYW4N8QGQ5W4GB6YT01';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const HOME_BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const ORDER = '01KJXYKJYW4N8QGQ5W4GB6YT09';

const API_KEY = 'sk-ant-api03-SECRETSECRETSECRET';
const SIGN_IN_DIR = '/Users/sam/.claude-work';
const RELAY_KEY = 'relay-key-SECRETSECRET';

/**
 * A home config as the server holds it, with a credential reference, a Claude
 * sign-in folder, a relay key and a way in, next to the sections the view reads.
 */
const HOME_CONFIG = {
  futureSection: { token: API_KEY },
  providers: { anthropic: { apiKey: API_KEY } },
  sessionRelay: { key: RELAY_KEY, enabled: true },
  remoteAccess: { enabled: true, token: RELAY_KEY },
  auth: { password: API_KEY },
  network: { listen: '0.0.0.0' },
  runtimes: {
    default: 'claude-code',
    defaultTrustStop: 'autonomy',
    maxAgentChats: 8,
    futureRuntimeField: API_KEY,
    environment: { pass: ['ANTHROPIC_API_KEY'], values: { ANTHROPIC_API_KEY: API_KEY } },
    claudeCode: {
      defaultModel: 'opus',
      defaultEffort: 'high',
      defaultTrustStop: null,
      defaultAccount: 'work',
      futureClaudeField: API_KEY,
      accounts: [
        { id: 'work', path: SIGN_IN_DIR, label: 'Work', token: API_KEY, futureRowField: API_KEY },
        { id: 'Bad Id!', path: '/Users/sam/.claude-odd', label: 'Odd' },
      ],
      projectAccounts: { '/work/cedar': 'work' },
    },
    codex: {
      enabled: true,
      defaultModel: 'gpt-5',
      defaultEffort: null,
      defaultTrustStop: 'act',
      apiKey: API_KEY,
    },
  },
} as const;

/** A view that fits, to change one part of at a time. */
const VIEW = computerConfigViewOf(HOME_CONFIG as unknown as ComputerConfigSource)!;

/** Every object path in a value, the root included. */
function objectPaths(value: unknown, path: (string | number)[] = []): (string | number)[][] {
  if (value === null || typeof value !== 'object') return [];
  const here = Array.isArray(value) ? [] : [path];
  return [
    ...here,
    ...Object.entries(value).flatMap(([key, child]) =>
      objectPaths(child, [...path, Array.isArray(value) ? Number(key) : key])
    ),
  ];
}

/** A copy of `value` with `key: extra` added to the object at `path`. */
function withExtra(value: unknown, path: (string | number)[], key: string, extra: unknown) {
  const copy = structuredClone(value) as Record<string | number, unknown>;
  let at = copy;
  for (const step of path) at = at[step] as Record<string | number, unknown>;
  at[key] = extra;
  return copy;
}

/** Why a schema node could carry something unnamed, or `null` when it cannot. */
function looseNode(schema: z.ZodType, where: string): string | null {
  const def = (schema as unknown as { _zod: { def: Record<string, unknown> & { type: string } } })
    ._zod.def;
  const inner = (key: string) => looseNode(def[key] as z.ZodType, where);
  switch (def.type) {
    case 'object': {
      const catchall = def.catchall as z.ZodType | undefined;
      const strict = (catchall as unknown as { _zod?: { def: { type: string } } })?._zod?.def.type;
      if (strict !== 'never') return `${where} is not strict`;
      const shape = def.shape as Record<string, z.ZodType>;
      for (const [key, child] of Object.entries(shape)) {
        const why = looseNode(child, `${where}.${key}`);
        if (why) return why;
      }
      return null;
    }
    case 'array':
      return inner('element');
    case 'nullable':
    case 'optional':
      return inner('innerType');
    case 'string':
      return (schema as unknown as { maxLength: number | null }).maxLength === null
        ? `${where} is an unbounded string`
        : null;
    case 'enum':
    case 'boolean':
    case 'number':
    case 'literal':
      return null;
    default:
      return `${where} is a ${def.type}`;
  }
}

describe('the config view (O16)', () => {
  it('has no node that could carry an unnamed field: every object strict, every string bounded', () => {
    expect(looseNode(ComputerConfigViewSchema, 'view')).toBeNull();
  });

  it.each(['apiKey', 'token', 'signIn', 'path', 'key', 'remoteAccess', 'sessionRelay'])(
    'refuses `%s` added at any level',
    (key) => {
      const paths = objectPaths(VIEW);
      expect(paths.length).toBeGreaterThan(4);
      for (const path of paths) {
        expect(
          ComputerConfigViewSchema.safeParse(withExtra(VIEW, path, key, API_KEY)).success
        ).toBe(false);
      }
    }
  );

  it('built from a config holding a credential, a sign-in folder and a key, holds none of them', () => {
    const text = JSON.stringify(VIEW);
    for (const secret of [API_KEY, SIGN_IN_DIR, RELAY_KEY, '0.0.0.0', 'ANTHROPIC_API_KEY']) {
      expect(text).not.toContain(secret);
    }
    for (const way of ['providers', 'sessionRelay', 'remoteAccess', 'auth', 'network', 'future']) {
      expect(text).not.toContain(way);
    }
  });

  it('sends a default account only when it is one of the rows sent: an older one can be a folder', () => {
    const claudeCode = { ...HOME_CONFIG.runtimes.claudeCode, defaultAccount: SIGN_IN_DIR };
    const config = { ...HOME_CONFIG, runtimes: { ...HOME_CONFIG.runtimes, claudeCode } };
    const view = computerConfigViewOf(config as unknown as ComputerConfigSource)!;
    expect(view.runtimes.claudeCode.defaultAccount).toBeNull();
    expect(JSON.stringify(view)).not.toContain(SIGN_IN_DIR);
  });

  it('never trims a row it cannot carry, and bounds a label', () => {
    const accounts = [
      { id: 'a'.repeat(65), path: SIGN_IN_DIR, label: 'Long' },
      { id: 'home', path: SIGN_IN_DIR, label: 'x'.repeat(121) },
    ];
    const claudeCode = { ...HOME_CONFIG.runtimes.claudeCode, accounts, defaultAccount: 'home' };
    const config = { ...HOME_CONFIG, runtimes: { ...HOME_CONFIG.runtimes, claudeCode } };
    const view = computerConfigViewOf(config as unknown as ComputerConfigSource)!;
    expect(view.runtimes.claudeCode.accounts).toEqual([{ id: 'home', label: null }]);
    expect(view.runtimes.claudeCode.defaultAccount).toBe('home');
  });

  it('names Claude accounts as references only, leaving out an id it cannot carry', () => {
    expect(VIEW.runtimes.claudeCode.accounts).toEqual([{ id: 'work', label: 'Work' }]);
    expect(VIEW.runtimes.claudeCode.defaultAccount).toBe('work');
    expect(VIEW.runtimes.default).toBe('claude-code');
    expect(VIEW.runtimes.codex).toEqual({
      enabled: true,
      defaultModel: 'gpt-5',
      defaultEffort: null,
      defaultTrustStop: 'act',
    });
  });
});

const PAUSE: AgentPauseRequest = {
  op: 'agent.pause',
  agentId: AGENT,
  orderId: ORDER,
  homeBootId: HOME_BOOT,
};
const RESUME: AgentPauseRequest = {
  op: 'agent.resume',
  agentId: AGENT,
  orderId: ORDER,
  homeBootId: HOME_BOOT,
};
const CONFIG: ConfigChangedRequest = {
  op: 'config.changed',
  version: 7,
  homeBootId: '01KJXYKJYW4N8QGQ5W4GB6YB01',
  view: VIEW,
};

describe('agent.pause, agent.resume and config.changed', () => {
  it.each([PAUSE, RESUME, CONFIG])(
    'round-trip through the frame the computer decodes: $op',
    (request) => {
      const text = encodePauseConfigFrame(ID, request);
      expect(text).not.toBeNull();
      const frame = HomeToAgentComputerFrameSchema.parse(JSON.parse(text!));
      expect(frame).toEqual({ type: 'request', id: ID, request });
    }
  );

  it('will not send a pause without its order', () => {
    const { orderId: _order, ...bare } = PAUSE;
    expect(encodePauseConfigFrame(ID, bare as AgentPauseRequest)).toBeNull();
  });

  it('will not send a view carrying a field outside it', () => {
    const view = withExtra(VIEW, ['runtimes', 'claudeCode'], 'token', API_KEY);
    expect(encodePauseConfigFrame(ID, { ...CONFIG, view } as ConfigChangedRequest)).toBeNull();
  });

  it('reads a pause answer only for that agent and that state', () => {
    expect(parseAgentPauseAnswer(PAUSE)({ agentId: AGENT, paused: true })).toEqual({
      agentId: AGENT,
      paused: true,
    });
    expect(parseAgentPauseAnswer(PAUSE)({ agentId: AGENT, paused: false })).toBeNull();
    expect(parseAgentPauseAnswer(RESUME)({ agentId: AGENT, paused: false })).not.toBeNull();
    expect(
      parseAgentPauseAnswer(PAUSE)({ agentId: '01HZY8X3K7Q4M2N6P9R5T1V0WC', paused: true })
    ).toBeNull();
  });

  it('reads a config answer only for the version sent', () => {
    expect(parseConfigChangedAnswer(CONFIG)({ version: 7 })).toEqual({ version: 7 });
    expect(parseConfigChangedAnswer(CONFIG)({ version: 6 })).toBeNull();
  });
});
