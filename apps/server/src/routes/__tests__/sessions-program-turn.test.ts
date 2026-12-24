/**
 * @vitest-environment node
 *
 * A program's words over `POST /api/sessions/:id/messages`, down to what the
 * runtime is handed (spec `send-to-an-agent` D13a, DOR-5325): a send, a send
 * that waits behind a running turn, and a steer each carry the key's level as
 * the turn's bound, and the outside mark unless its owner trusted its words. A
 * program's words wait for a turn within its level: a steer joins a running
 * turn only when that turn's level is within the key's bound.
 *
 * The routes, the launch, the dispatcher, the queue and the turn-level record
 * run for real. Only the runtime registry, the folder boundary and config are
 * stubbed, and the runtime is the test double.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamEvent } from '@dorkos/shared/types';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import { FakeAgentRuntime, createMockSession } from '@dorkos/test-utils';

let runtime: AgentRuntime;

vi.mock('../../lib/boundary.js', () => ({
  // The protected-folder rule finds the home folder through this.
  expandTilde: (p: string) => (p === '~' ? (process.env.HOME ?? '/') : p),
  validateBoundary: vi.fn(async (p: string) => p),
  validateBoundaryOrDorkHome: vi.fn(async (p: string) => p),
  getBoundary: vi.fn(() => '/mock/home'),
  initBoundary: vi.fn().mockResolvedValue('/mock/home'),
  isWithinBoundary: vi.fn().mockResolvedValue(true),
  BoundaryError: class BoundaryError extends Error {},
}));
vi.mock('../../services/core/runtime-registry.js', () => ({
  runtimeRegistry: {
    computerRuntimeForAgentPath: () => undefined,
    getNativeSessionCwd: vi.fn(() => null),
    getDefault: vi.fn(() => runtime),
    get: vi.fn(() => runtime),
    getAllCapabilities: vi.fn(() => ({})),
    getDefaultType: vi.fn(() => 'fake'),
    resolveForSession: vi.fn(async () => runtime),
    resolveForSessionWithOwnership: vi.fn(async () => ({ runtime, bound: true })),
    getSessionRuntimeType: vi.fn(async () => 'fake'),
    getSessionAgentPath: vi.fn(async () => null),
    persistSessionRuntime: vi.fn(async () => {}),
    getSessionSettings: vi.fn(async () => null),
    has: vi.fn(() => true),
  },
  RuntimeNotRegisteredError: class RuntimeNotRegisteredError extends Error {},
}));
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn().mockReturnValue(null), set: vi.fn() },
}));
vi.mock('@dorkos/shared/manifest', () => ({ readManifest: vi.fn(async () => null) }));

import { Hono } from 'hono';
import { createTestDb } from '@dorkos/test-utils/db';
import type { MeshCore } from '@dorkos/mesh';
import type { ApiEnv } from '../../http/api-chain.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { createSessionRoutes } from '../sessions.js';
import { mountSessionRoutes } from './chat-read-routes.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { installPrograms, keyUser } from '../../lib/program-reach/__tests__/program-fixture.js';
import { recordTurnLevels } from '../../services/core/turn-power/turn-levels.js';
import {
  MessageQueueStore,
  setMessageQueueStore,
} from '../../services/session/message-queue-store.js';
import { resetMessageDispatcher } from '../../services/session/message-dispatcher.js';
import { disposeProjector } from '../../services/session/session-state-projector.js';
import {
  initSessionVisibility,
  resetSessionVisibility,
} from '../../services/record/audit/session-visibility.js';
import { registerClaudeCodeFacts } from '../../startup/register-claude-code-facts.js';
import {
  sessionAgentFacts,
  setSessionAgentFacts,
} from '../../services/session/turn-port/agent-facts.js';

// What the server's startup registers: unregistered, the protected-path policy refuses every path.
registerClaudeCodeFacts();

/** The chat's folder: one no agent owns, outside DorkOS's own files. */
const FOLDER = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'program-turn-')));
afterAll(() => fs.rmSync(FOLDER, { recursive: true, force: true }));

const SESSION = '00000000-0000-4000-8000-0000000053a5';
const ACT = { asks: 'when-risky', reach: 'edit' } as const;
const FULL = { asks: 'never', reach: 'everything' } as const;
const PERSON: RequestUser = { userId: 'owner-1', credential: 'cookie' };

const unwiredFacts = sessionAgentFacts();
let fake: FakeAgentRuntime;
/** The mode the session is stored at: what a person's turn runs at. */
let storedMode: string;
let releaseTurn: () => void;

/** Post to the chat as `user`, from this computer. */
async function post(body: Record<string, unknown>, user: RequestUser) {
  const app = new Hono<ApiEnv>().use('*', async (c, next) => {
    c.set('user', user);
    c.set('body', body);
    await next();
  });
  const meshCore = { listWithPaths: () => [] } as unknown as MeshCore;
  mountSessionRoutes(app, createSessionRoutes({ meshCore }));
  const headers = { 'content-type': 'application/json', host: 'localhost:4242' };
  const res = await app.request(
    `/api/sessions/${SESSION}/messages`,
    { method: 'POST', headers, body: JSON.stringify(body) },
    { incoming: { headers, socket: { remoteAddress: '127.0.0.1' } } } as never
  );
  expect(res.status).toBe(202);
  return (await res.json()) as { outcome?: { applied: string; degradedBecause?: string } };
}

/** What the runtime was handed for the `n`th turn (from 1), once it starts. */
async function turnOpts(n: number): Promise<MessageOpts | undefined> {
  await vi.waitFor(() => expect(fake.sendMessage.mock.calls.length).toBeGreaterThanOrEqual(n));
  return fake.sendMessage.mock.calls[n - 1]![2];
}

/** A turn that stays open until the case releases it. */
function heldTurn(): () => AsyncGenerator<StreamEvent> {
  const gate = new Promise<void>((resolve) => {
    releaseTurn = resolve;
  });
  return async function* () {
    yield { type: 'text_delta', data: { text: 'working' } } as StreamEvent;
    await gate;
    yield { type: 'done', data: {} } as StreamEvent;
  };
}

async function* quickTurn(): AsyncGenerator<StreamEvent> {
  yield { type: 'done', data: {} } as StreamEvent;
}

beforeEach(() => {
  setMessageQueueStore(new MessageQueueStore(createTestDb()));
  // Startup's port, as far as the launch reads it here: the chat's folder is no room's files.
  setSessionAgentFacts({ ...unwiredFacts, insideRoomsDir: () => false });
  initSessionVisibility((ids) => new Map(ids.map((id) => [id, 'space'] as const)));
  installPrograms([
    { id: 'key-act', row: { reach: 'all', levelJson: JSON.stringify(ACT) } },
    { id: 'key-full', row: { reach: 'all', levelJson: JSON.stringify(FULL) } },
    {
      id: 'key-trusted',
      row: { reach: 'all', levelJson: JSON.stringify(ACT), wordsTrusted: true },
    },
  ]);
  fake = new FakeAgentRuntime();
  fake.getCapabilities.mockReturnValue({ ...fake.getCapabilities(), supportsSteer: true });
  fake.acquireLock.mockReturnValue(true);
  fake.isLocked.mockReturnValue(false);
  fake.getLockInfo.mockReturnValue(null);
  fake.hasSession.mockReturnValue(true);
  fake.getInternalSessionId.mockReturnValue(SESSION);
  fake.getSession.mockResolvedValue(createMockSession({ id: SESSION, cwd: FOLDER }));
  fake.getSessionCwd = () => FOLDER;
  storedMode = 'bypassPermissions';
  // The registry's own wrapper, so every turn records the level it ran at.
  runtime = recordTurnLevels(fake as unknown as AgentRuntime, () => storedMode);
  releaseTurn = () => {};
});

afterEach(() => {
  releaseTurn();
  resetMessageDispatcher();
  setMessageQueueStore(undefined);
  disposeProjector(SESSION);
  resetSessionVisibility();
  installProgramReach(null);
  setSessionAgentFacts(undefined);
});

describe('a program’s message, as the runtime receives it', () => {
  it('runs a send at the key’s level, marked as outside words', async () => {
    fake.withScenarios([quickTurn]);
    await post({ content: 'status?' }, keyUser('key-act'));
    expect(await turnOpts(1)).toMatchObject({
      permissionCeiling: ACT,
      carriedMarks: { outsider: true },
    });
  });

  it('keeps a trusted key’s steer out of a person’s looser turn, and runs it after at its level', async () => {
    fake.withScenarios([heldTurn(), quickTurn]);
    await post({ content: 'long job' }, PERSON);
    await turnOpts(1);

    const steer = await post({ content: 'and this', disposition: 'steer' }, keyUser('key-trusted'));

    expect(steer.outcome).toMatchObject({ applied: 'queue', degradedBecause: 'not-steerable' });
    expect(fake.deliverIntoTurn).not.toHaveBeenCalled();
    releaseTurn();
    const opts = await turnOpts(2);
    expect(opts).toMatchObject({ permissionCeiling: ACT });
    expect(opts?.carriedMarks).toBeUndefined();
  });

  it('keeps a marked key’s steer out of a marked turn at a looser level', async () => {
    fake.withScenarios([heldTurn(), quickTurn]);
    await post({ content: 'long job' }, keyUser('key-full'));
    expect(await turnOpts(1)).toMatchObject({ carriedMarks: { outsider: true } });

    const steer = await post({ content: 'and this', disposition: 'steer' }, keyUser('key-act'));

    expect(steer.outcome).toMatchObject({ applied: 'queue', degradedBecause: 'not-steerable' });
    expect(fake.deliverIntoTurn).not.toHaveBeenCalled();
    releaseTurn();
    expect(await turnOpts(2)).toMatchObject({
      permissionCeiling: ACT,
      carriedMarks: { outsider: true },
    });
  });

  it('lets a trusted key’s steer join a running turn within its level', async () => {
    storedMode = 'default';
    fake.withScenarios([heldTurn()]);
    await post({ content: 'long job' }, PERSON);
    await turnOpts(1);

    const steer = await post({ content: 'and this', disposition: 'steer' }, keyUser('key-trusted'));

    expect(steer.outcome).toMatchObject({ applied: 'steer' });
    expect(fake.deliverIntoTurn).toHaveBeenCalledWith(
      SESSION,
      'and this',
      expect.objectContaining({ mode: 'steer' })
    );
  });
});
