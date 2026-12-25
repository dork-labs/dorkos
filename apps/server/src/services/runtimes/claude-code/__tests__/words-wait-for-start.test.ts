/**
 * D20 on Claude Code (spec `space-computer-contract` §5.2): on both send paths
 * nothing reaches the SDK until the promise `proceed()` returned settles, and
 * nothing ever does when the turn is dropped. Only the SDK is a fake.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { createTestDb } from '@dorkos/test-utils/db';
import type { StreamEvent } from '@dorkos/shared/types';
import { initBoundary } from '../../../../lib/boundary.js';
import { initConfigManager } from '../../../core/config-manager.js';
import { RuntimeRegistry } from '../../../core/runtime-registry.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { throughTestSeam } from '../../../../__tests__/setup/turn-rules-wiring.js';
import { ClaudeCodeRuntime } from '../claude-code-runtime.js';
import { FakeCli } from '../sessions/__tests__/fake-persistent-cli.js';

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: vi.fn() }));

let root: string;
let home: string;
let cli: FakeCli;
let runtime: ClaudeCodeRuntime;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'words-wait-')));
  home = join(root, 'agent');
  for (const dir of ['agent', 'account', 'dork']) mkdirSync(join(root, dir));
  await initBoundary(root);
  vi.stubEnv('DORK_HOME', join(root, 'dork'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'account'));
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'])
    vi.stubEnv(key, '');
  registerTestHomes([home]);
  cli = new FakeCli();
  vi.mocked(query).mockReset();
  vi.mocked(query).mockImplementation(cli.query as unknown as typeof query);
});

afterEach(async () => {
  for (const process of cli.processes) process.endStream();
  await runtime.endSessionsWhere(() => true);
  clearTestHomes();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

/** What a test does the moment the runtime says it is ready, and whether a Stop was pressed. */
interface AtReady {
  then?: (sessionId: string) => void;
  stopAsked?: () => boolean;
}

/** Send one message whose start is recorded, or dropped, when the test says so. */
async function send(persistent: boolean, atReady: AtReady = {}) {
  initConfigManager(join(root, 'dork')).setDot('runtimes.claudeCode.persistentSession', persistent);
  runtime = throughTestSeam(new ClaudeCodeRuntime(join(root, 'dork'), home));
  const settings = new RuntimeRegistry();
  settings.setDb(createTestDb());
  runtime.setSessionSettings(settings);
  const sessionId = randomUUID();
  cli.nextSdkSessionId = sessionId;
  runtime.ensureSession(sessionId, { cwd: home, permissionMode: 'default' });
  let record!: () => void;
  let drop!: (reason: Error) => void;
  const start = new Promise<void>((resolve, reject) => {
    record = resolve;
    drop = reject;
  });
  const proceed = vi.fn(() => {
    atReady.then?.(sessionId);
    return start;
  });
  const shown: StreamEvent[] = [];
  const turn = (async () => {
    for await (const event of runtime.sendMessage(sessionId, 'when is high tide?', {
      cwd: home,
      dispatchHold: { proceed, hold: () => false, stopAsked: atReady.stopAsked },
    }))
      shown.push(event);
  })();
  turn.catch(() => undefined);
  await vi.waitFor(() => expect(proceed).toHaveBeenCalledOnce(), 10_000);
  // Time enough for words that did not wait to have gone out.
  await new Promise((resolve) => setTimeout(resolve, 200));
  return { record, drop, turn, shown };
}

const wordsSent = () =>
  cli.processes.flatMap((process) => process.inbox.map((message) => message.content));

describe.each([
  ['persistent', true],
  ['resume', false],
] as const)('the %s path', (_name, persistent) => {
  it('sends the words only once the turn’s start is recorded', async () => {
    const { record, turn } = await send(persistent);
    expect(query).not.toHaveBeenCalled();
    record();
    await turn;
    expect(wordsSent()).toEqual([expect.stringContaining('when is high tide?')]);
  }, 20_000);

  it('ends without sending them when the turn is dropped', async () => {
    const { drop, turn } = await send(persistent);
    drop(new Error('dropped'));
    await expect(turn).rejects.toThrow('dropped');
    expect(query).not.toHaveBeenCalled();
  }, 20_000);

  it('sends nothing when a Stop was pressed by the time it asks', async () => {
    const { record, turn, shown } = await send(persistent, { stopAsked: () => true });
    record();
    await turn;
    expect(wordsSent()).toEqual([]);
    expect(shown).toContainEqual({
      type: 'session_status',
      data: expect.objectContaining({ terminalReason: 'stopped_before_start' }),
    });
  }, 20_000);

  // Main before DOR-5295 answers these the same.
  it('finds no turn to steer or interrupt while it waits, and still sends the words', async () => {
    let steered: unknown;
    let stopped: unknown;
    const { record, turn } = await send(persistent, {
      then: (sessionId) => {
        steered = runtime.deliverIntoTurn(sessionId, 'and low tide?', {
          mode: 'steer',
          messageId: randomUUID(),
        });
        stopped = runtime.interruptQuery(sessionId);
      },
    });
    expect(await steered).toMatchObject({ delivered: false, reason: 'no-open-turn' });
    expect(await stopped).toMatchObject({ outcome: 'not-running' });
    record();
    await turn;
    expect(wordsSent()).toEqual([expect.stringContaining('when is high tide?')]);
  }, 20_000);
});
