/**
 * Work waiting for an account uses a saved API key: the key bills every launch
 * per use, so the account the work waited for no longer matters. A save that
 * ends a sign-in warning starts it at once; work waiting for usage still waits
 * for its next look, which is the reset when one is known. The key form says
 * what it will use before the save, and no time.
 *
 * Driven through the real run record, sign-in watch, key save and computer
 * port with its billing check; only the launch itself and the key's network
 * check are doubles.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { UserConfigSchema, type UserConfig } from '@dorkos/shared/config-schema';
import { ACCOUNT_RETRY_MS } from '@dorkos/shared/turn-account';
import type { StreamEvent } from '@dorkos/shared/types';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import { setConfigPort, type ConfigPort } from '../../services/core/config-port.js';
import { installStore } from '../../services/core/usage/__tests__/account-ranking.fixtures.js';
import { setAccountUsageStore } from '../../services/core/usage/current-usage-store.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { wakeAccountWaits } from '../../services/runs/account-wake.js';
import {
  getRunRecord,
  installRunRecord,
  turnPort,
  uninstallRunRecord,
} from '../../services/runs/index.js';
import { predictLaunchBillsPerToken } from '../../services/runtimes/claude-code/messaging/per-token-billing.js';
import { storeRuntimeCredential } from '../../services/runtimes/connect/credentials.js';
import { createComputerTurnPort } from '../../services/session/turn-port/computer-turn-port.js';
import type { ComputerTurnPort } from '../../services/session/turn-port/index.js';
import { portTaskTurns } from '../../services/tasks/execution/task-turns.js';
import { TaskStore } from '../../services/tasks/task-store.js';
import {
  resetSigninEpisodes,
  setRuntimeSigninSink,
  setSigninRecheck,
  watchRuntimeSignin,
} from '../../services/telemetry/index.js';
import { readTurnAccountFacts } from '../turn-account-facts.js';

const ROOT = '/accounts/meadow';
const CWD = '/demo/agents/scribe';

/** A Claude Code runtime whose chats all run on the one account. */
class OneAccountRuntime extends FakeAgentRuntime {
  override getSessionAccount = () => ROOT;
  hasSettledAccount = async () => true;
  accountRootForSession = async () => ROOT;
}

let runtime: OneAccountRuntime;
let handed: TurnStartRequest[];
let wakes: boolean[];

/** The port startup builds, its billing check included; only the launch is a double. */
const face: ComputerTurnPort = {
  ...createComputerTurnPort({
    meshCore: () => undefined,
    roomSessionPlace: () => undefined,
    accountFacts: readTurnAccountFacts,
    billsPerToken: () => predictLaunchBillsPerToken(),
  }),
  async start(request) {
    handed.push(request);
    return { accepted: true };
  },
  holds: () => false,
};

/** Settings with no key saved, which the save and the billing check both use. */
function settings(): ConfigPort {
  const state = { providers: {} } as UserConfig;
  state.runtimes = UserConfigSchema.shape.runtimes.parse(undefined);
  return {
    reader: {
      get: (key) => state[key],
      getAll: () => state,
      onChange: () => () => undefined,
    },
    writer: {
      set: (key, value) => {
        state[key] = value;
      },
    },
  };
}

async function* refused(): AsyncGenerator<StreamEvent> {
  yield {
    type: 'error',
    data: { message: 'Sign in again.', code: 'authentication_failed', category: 'auth_error' },
  } as StreamEvent;
}

/** One chat's turn on the account, refused for its sign-in. */
async function refusedChat(): Promise<void> {
  runtime.withScenarios([refused]);
  for await (const _ of watchRuntimeSignin(runtime).sendMessage('chat-person', 'hi'));
}

/** One worker pass, and everything it set going. */
async function pass(): Promise<void> {
  await getRunRecord()!.worker.runOnce();
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Let a wait for an account with no known reset come round again. */
async function nextLook(): Promise<void> {
  vi.setSystemTime(Date.now() + ACCOUNT_RETRY_MS + 1);
  await pass();
}

/** Save a key the service accepted, through the form's own save. */
async function saveKey(): Promise<void> {
  await storeRuntimeCredential('claude-code', 'sk-made-up', {
    store: { put: async (name) => `file:${name}`, get: async () => null, delete: async () => {} },
    checkKey: async () => ({ ok: true }),
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-11-30T12:00:00.000Z') });
  vi.stubEnv('ANTHROPIC_API_KEY', '');
  vi.stubEnv('ANTHROPIC_AUTH_TOKEN', '');
  setConfigPort(settings());
  resetSigninEpisodes();
  setSigninRecheck(null);
  handed = [];
  wakes = [];
  // What startup wires: an ended warning makes waiting work look again.
  setRuntimeSigninSink((event) => {
    if (event.edge === 'recovered') wakes.push(wakeAccountWaits());
  });
  installStore([{ id: 'meadow', weekly: 10 }]);
  runtime = new OneAccountRuntime('claude-code');
  runtimeRegistry.register(runtime);
});

afterEach(() => {
  uninstallRunRecord();
  setConfigPort(null);
  vi.unstubAllEnvs();
  setAccountUsageStore(undefined);
  setRuntimeSigninSink(null);
  setSigninRecheck(null);
  resetSigninEpisodes();
  vi.useRealTimers();
});

/** A scheduled run whose chat is on the account; what it waits on is read back. */
function fire() {
  const db = createTestDb();
  const tasks = new TaskStore(db);
  installRunRecord(db, {
    epoch: '01BOOTEPOCHSAVEDKEY0000000',
    now: () => Date.now(),
    computer: () => face,
  });
  const task = tasks.createTask({
    name: 'post-digest',
    description: 'test',
    prompt: 'Write the digest.',
    filePath: '/demo/tasks/post-digest/SKILL.md',
  });
  const run = tasks.createRun(task.id, 'scheduled');
  portTaskTurns(turnPort, tasks).open({
    runId: run.id,
    sessionId: 'chat-digest',
    cwd: CWD,
    prompt: 'Write the digest.',
    runtime: 'claude-code',
    permissionMode: 'acceptEdits',
    settings: { accountHint: 'meadow' },
    systemPromptAppend: '',
    attended: false,
    hasStarted: true,
  });
  return () => getRunRecord()!.store.findBySource(`task-run:${run.id}`)!;
}

const WAITS = { status: 'queued', waitReason: 'account_out' };

it('work waiting for a signed-out account starts when a key is saved, and not before', async () => {
  await refusedChat();
  await refusedChat();
  const run = fire();
  await pass();
  expect(run()).toMatchObject(WAITS);

  // No key saved: each later look waits again.
  await nextLook();
  expect(handed).toEqual([]);
  expect(run()).toMatchObject(WAITS);

  // Saved: the work looks again at once and starts, with no chat's reply needed.
  await saveKey();
  expect(wakes).toEqual([true]);
  await pass();
  expect(handed.map((request) => request.accountRef)).toEqual(['meadow']);
});

it('work waiting for usage still waits for the reset after a save, then uses the key', async () => {
  const reset = '2026-12-02T09:00:00.000Z';
  installStore([{ id: 'meadow', weekly: 100, state: 'limited', resetsAt: reset }]);
  const run = fire();
  await pass();
  expect(run()).toMatchObject(WAITS);

  // No sign-in warning ended, so nothing wakes it before the reset.
  await saveKey();
  await pass();
  await nextLook();
  expect(wakes).toEqual([]);
  expect(handed).toEqual([]);

  // The account still reads as out; the key is what lets the work go.
  vi.setSystemTime(Date.parse(reset));
  await pass();
  expect(handed.map((request) => request.accountRef)).toEqual(['meadow']);
});
