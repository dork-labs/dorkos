/**
 * The runtime setup screens' reads and writes on both of the mount's doors (DOR-4978): their REST
 * path and `POST /api/capabilities/{id}/invoke` do the same work, refuse in the same words, and
 * write no more to the log than the hand routes did.
 *
 * @vitest-environment node
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import request from '@dorkos/test-utils/supertest';

import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { logger } from '../../lib/logger.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { runtimeReadsDomain } from '../../services/core/runtime-doors/runtime-read-capabilities.js';
import {
  setRuntimeSetupPort,
  type RuntimeSetupPort,
} from '../../services/core/runtime-doors/runtime-setup/runtime-setup-port.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';

/** What an unexpected error says, which only a log line the hand route wrote may carry. */
const MARKER = 'made-up-marker';
const INFERENCE = {
  source: 'local',
  provider: 'made-up',
  protocol: 'openai-responses',
  endpoint: 'http://127.0.0.1:4444/v1',
  model: 'made-up-model',
  contextWindow: 8192,
  maxOutputTokens: 100,
} as const;
const CATALOG = { endpoint: null, models: [] };
const FOUND = { running: false, models: [], installed: [], installMethod: 'manual' as const };
const SUGGESTED = {
  hardware: { totalRamBytes: 1, vramBytes: null, unifiedMemory: false },
  models: [],
};
const CHECK = { account: { runtime: 'claude-code', accountId: 'work' }, probe: 'failed' as const };

const port = {
  creditsModels: vi.fn(),
  findOllama: vi.fn(),
  ollamaModels: vi.fn(),
  startLogin: vi.fn(),
  saveInference: vi.fn(),
  checkAccountUsage: vi.fn(),
  hideFoundFolder: vi.fn(),
};

const registry = composeRegistry([runtimeReadsDomain], { logger });
const target = swappableServer();
const server = target.mount(
  honoGroupListener([
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: runtimeReadsDomain.capabilities,
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ])
);

let home: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-runtime-setup-doors-'));
  initConfigManager(home);
  setRuntimeSetupPort(port as unknown as RuntimeSetupPort);
});
afterAll(() => {
  setRuntimeSetupPort(undefined);
  rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
  vi.clearAllMocks();
  port.creditsModels.mockResolvedValue(CATALOG);
  port.findOllama.mockResolvedValue(FOUND);
  port.ollamaModels.mockResolvedValue(SUGGESTED);
  port.startLogin.mockResolvedValue({ kind: 'done', result: { ok: true } });
  port.saveInference.mockReturnValue(undefined);
  port.checkAccountUsage.mockResolvedValue({ kind: 'checked', check: CHECK });
  port.hideFoundFolder.mockReturnValue('hidden');
});
afterEach(() => vi.restoreAllMocks());

/** One capability, asked on its own path with `body`, and by id with `input`. */
interface Door {
  readonly id: string;
  readonly method: 'get' | 'post' | 'put';
  readonly path: string;
  readonly body?: object;
  readonly input: object;
  /** What a good call answers, and what did the work. */
  readonly answer?: unknown;
  readonly work: keyof typeof port;
  readonly called: unknown[];
}

const DOORS: readonly Door[] = [
  {
    id: 'runtimes.list_doe_credits_models',
    method: 'get',
    path: '/api/runtimes/doe/credits-models?protocol=openai-responses',
    input: { protocol: 'openai-responses' },
    answer: CATALOG,
    work: 'creditsModels',
    called: ['openai-responses'],
  },
  {
    id: 'runtimes.find_ollama',
    method: 'get',
    path: '/api/runtimes/opencode/ollama',
    input: {},
    answer: FOUND,
    work: 'findOllama',
    called: [],
  },
  {
    id: 'runtimes.list_ollama_models',
    method: 'get',
    path: '/api/runtimes/opencode/ollama/models',
    input: {},
    answer: SUGGESTED,
    work: 'ollamaModels',
    called: [],
  },
  {
    id: 'runtimes.start_login',
    method: 'post',
    path: '/api/runtimes/claude-code/login',
    body: { accountId: 'work' },
    input: { runtime: 'claude-code', accountId: 'work' },
    answer: { ok: true },
    work: 'startLogin',
    called: ['claude-code', { accountId: 'work' }],
  },
  {
    id: 'runtimes.set_doe_inference',
    method: 'put',
    path: '/api/runtimes/doe/inference',
    body: INFERENCE,
    input: INFERENCE,
    answer: { ok: true },
    work: 'saveInference',
    called: [INFERENCE],
  },
  {
    id: 'runtimes.check_account_usage',
    method: 'post',
    path: '/api/runtimes/claude-code/accounts/work/usage-checks',
    input: { id: 'work' },
    answer: CHECK,
    work: 'checkAccountUsage',
    called: ['work'],
  },
  {
    id: 'runtimes.dismiss_found_folder',
    method: 'post',
    path: '/api/runtimes/claude-code/accounts/found/dismiss',
    body: { path: '/made-up/.claude2' },
    input: { path: '/made-up/.claude2' },
    work: 'hideFoundFolder',
    called: ['/made-up/.claude2'],
  },
];

const onPath = ({ method, path }: Pick<Door, 'method' | 'path'>, body?: object) => {
  const call = request(server)[method](path);
  return body === undefined ? call : call.send(body);
};
const byId = (id: string, input: object) =>
  request(server).post(`/api/capabilities/${id}/invoke`).send(input);

/** The status, code and sentence of both doors' refusals. */
async function bothRefusals(door: Door, body: object | undefined, input: object) {
  const answers = [await onPath(door, body), await byId(door.id, input)];
  return answers.map((res) => [res.status, res.body.code, res.body.detail]);
}

/** Every logger call of the real logger, as text. */
function watchLogger(): () => string {
  const spies = (['info', 'warn', 'error', 'debug'] as const).map((level) =>
    vi.spyOn(logger, level).mockImplementation(() => undefined as never)
  );
  return () =>
    JSON.stringify(
      spies.flatMap((spy) => spy.mock.calls),
      (_key, value: unknown) => (value instanceof Error ? `${value.message} ${value.stack}` : value)
    );
}

describe.each(DOORS)('$id', (door) => {
  it('does the same work on its path and by id', async () => {
    const rest = await onPath(door, door.body);
    if (door.answer === undefined) {
      expect([rest.status, rest.text]).toEqual([204, '']);
    } else {
      expect([rest.status, rest.body]).toEqual([200, door.answer]);
    }
    const invoke = await byId(door.id, door.input);
    expect([200, 204]).toContain(invoke.status);
    if (door.answer !== undefined) expect(invoke.body).toEqual(door.answer);
    expect(port[door.work].mock.calls).toEqual([door.called, door.called]);
  });

  it('answers a failure with a fixed sentence, on both doors', async () => {
    const logged = watchLogger();
    port[door.work].mockImplementation(() => {
      throw new TypeError(MARKER);
    });
    const [rest, invoke] = await bothRefusals(door, door.body, door.input);
    expect(rest).toEqual(invoke);
    expect(JSON.stringify(rest)).not.toContain(MARKER);
    // Hiding a folder keeps the hand route's own line, which names its error.
    if (door.id === 'runtimes.dismiss_found_folder') {
      expect(rest).toEqual([500, 'internal_error', 'Could not hide that folder. Try again.']);
      expect(logged()).toContain('[Runtimes] Could not hide a Claude account folder');
    } else {
      expect(logged()).not.toContain(MARKER);
    }
    if (door.id === 'runtimes.list_doe_credits_models') {
      expect(rest).toEqual([
        503,
        'temporarily_unavailable',
        'DorkOS credits models are unavailable.',
      ]);
    }
  });
});

it('puts each door behind its own hand route’s check, in that route’s words', () => {
  // What each check answers every kind of caller is held to the hand routes in `place-bar.test.ts`,
  // `front-door-subjects.test.ts` and `decision-subjects.test.ts`.
  const connect = 'Runtime connect actions are only available on this computer.';
  const bars = DOORS.map(({ id }) => {
    const http = registry.get(id)!.surfaces.http!;
    const words = http.placeSentence ?? http.frontDoorSubject ?? http.decisionSubject;
    return [id, http.callerBar, words];
  });
  expect(bars).toEqual([
    [
      'runtimes.list_doe_credits_models',
      'place',
      'Model setup is only available on this computer.',
    ],
    ['runtimes.find_ollama', 'place', connect],
    ['runtimes.list_ollama_models', 'place', connect],
    ['runtimes.start_login', 'front-door', "a runtime's sign-in"],
    ['runtimes.set_doe_inference', 'front-door', 'model settings'],
    ['runtimes.check_account_usage', 'decision-authority', "an account's usage check"],
    ['runtimes.dismiss_found_folder', 'decision-authority', 'which account folders are hidden'],
  ]);
});

describe('refusals in the hand routes’ words, on both doors', () => {
  const door = (id: string) => DOORS.find((each) => each.id === id)!;

  it('starting a sign-in', async () => {
    const login = door('runtimes.start_login');
    const refused = (sentence: string) => Array(2).fill([400, 'invalid_request', sentence]);
    expect(
      await bothRefusals({ ...login, path: '/api/runtimes/opencode/login' }, undefined, {
        runtime: 'opencode',
      })
    ).toEqual(refused('This app does not support sign-in.'));
    const folder = { accountRoot: '/made-up' };
    expect(await bothRefusals(login, folder, { runtime: 'claude-code', ...folder })).toEqual(
      refused('Choose an account from Runtimes.')
    );
    expect(port.startLogin).not.toHaveBeenCalled();
    port.startLogin.mockResolvedValue({ kind: 'account-unusable' });
    expect(await bothRefusals(login, {}, { runtime: 'claude-code' })).toEqual(
      refused('This account cannot be used. Choose another in Runtimes.')
    );
    port.startLogin.mockResolvedValue({ kind: 'no-accounts' });
    expect(await bothRefusals(login, { accountId: 'a' }, login.input)).toEqual(
      refused('This app does not use account folders.')
    );
  });

  it('a sign-in whose body names a runtime, after the caller check', async () => {
    const login = door('runtimes.start_login');
    for (const type of ['codex', 'claude-code']) {
      const res = await onPath(login, { type, accountId: 'work' });
      expect([res.status, res.body.detail]).toEqual([400, 'Choose an account from Runtimes.']);
      const agent = await onPath(login, { type }).set('X-DorkOS-Agent', 'made-up');
      expect([agent.status, agent.body.code]).toEqual([403, 'operator_only']);
    }
    expect(port.startLogin).not.toHaveBeenCalled();
  });

  it('a usage check sent a list, which the mount never reads as input', async () => {
    const res = await onPath(door('runtimes.check_account_usage'), []);
    expect([res.status, res.body.code]).toEqual([400, 'invalid_request']);
    expect(port.checkAccountUsage).not.toHaveBeenCalled();
  });

  it('a usage check of an account nobody registered, and before the store runs', async () => {
    const check = door('runtimes.check_account_usage');
    port.checkAccountUsage.mockResolvedValue({ kind: 'unknown-account' });
    expect(await bothRefusals(check, undefined, check.input)).toEqual(
      Array(2).fill([404, 'not_found', 'No Claude Code account is called "work".'])
    );
    port.checkAccountUsage.mockResolvedValue({ kind: 'not-ready' });
    expect(await bothRefusals(check, undefined, check.input)).toEqual(
      Array(2).fill([503, 'temporarily_unavailable', 'Account usage is not available yet.'])
    );
  });

  it('a folder the found list does not offer, and no folder', async () => {
    const hide = door('runtimes.dismiss_found_folder');
    port.hideFoundFolder.mockReturnValue('not-found');
    expect(await bothRefusals(hide, hide.body, hide.input)).toEqual(
      Array(2).fill([
        400,
        'invalid_request',
        'That folder is not one of the account folders found on this computer.',
      ])
    );
    expect(await bothRefusals(hide, {}, {})).toEqual(
      Array(2).fill([400, 'invalid_request', 'Send the folder to hide as `path`.'])
    );
  });

  it('model settings that name a key, and a format DorkOS does not know', async () => {
    const save = door('runtimes.set_doe_inference');
    const keyed = { ...INFERENCE, credentialRef: 'file:made-up' };
    expect(await bothRefusals(save, keyed, keyed)).toEqual(
      Array(2).fill([400, 'invalid_request', 'Check the model, endpoint, and token limits.'])
    );
    expect(port.saveInference).not.toHaveBeenCalled();
    const list = door('runtimes.list_doe_credits_models');
    expect(
      await bothRefusals(
        { ...list, path: '/api/runtimes/doe/credits-models?protocol=other' },
        undefined,
        { protocol: 'other' }
      )
    ).toEqual(Array(2).fill([400, 'invalid_request', 'Choose a model protocol.']));
  });
});
