/**
 * Codex reports each ending DorkOS chooses for a chat's background work
 * (DOR-3844): the four-hour ceiling, a pause and a credits unlink, each once,
 * with how many jobs and whether all of it stopped.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  makeAppServerHarness,
  PERSON_HOME,
  CREDITS_ENV_HOME,
} from '../../__tests__/app-server-harness.js';
import { backgroundCommandTurn } from '../../__tests__/fake-app-server.js';
import { CodexBackgroundWork, type BackgroundTask, type CeilingStop } from '../background-work.js';
import type { BackgroundEnding } from '@dorkos/shared/agent-runtime';
import { connectBackgroundEndingReporter } from '../../../shared/background/background-endings.js';
import type { CreditsRelay } from '../../../../core/cloud/credits-relay.js';

const task = (taskId: string, over: Partial<BackgroundTask> = {}): BackgroundTask => ({
  taskId,
  kind: 'bash',
  sessionId: 's1',
  threadId: 't1',
  processKey: 'p1',
  processId: `proc-${taskId}`,
  label: 'pnpm dev',
  turnStatus: 'completed',
  ...over,
});

describe('the ceiling', () => {
  const CEILING = 1_000;
  let ended: BackgroundEnding[];
  beforeEach(() => {
    vi.useFakeTimers();
    ended = [];
  });
  afterEach(() => vi.useRealTimers());

  /** A tracker whose terminate answers per task id. */
  function tracker(answer: (taskId: string) => Promise<CeilingStop>) {
    const terminate = vi.fn((t: BackgroundTask) => answer(t.taskId));
    const work = new CodexBackgroundWork({
      onWake: () => true,
      terminate,
      onEnded: (e) => void ended.push(e),
      ceilingMs: CEILING,
    });
    return { work, terminate };
  }

  it('stops a turn’s leftovers together and reports them once', async () => {
    const { work, terminate } = tracker(async () => ({ stopped: true, mayRemain: false }));
    work.track([task('cmd-1'), task('helper-1', { kind: 'agent', processId: undefined })]);
    await vi.advanceTimersByTimeAsync(CEILING * 3);
    expect(terminate).toHaveBeenCalledTimes(2);
    // Saved before the stop, settled after it, under one key.
    const at = expect.any(Number);
    expect(ended).toEqual([
      { sessionId: 's1', reason: 'ceiling', jobs: 2, outcome: 'pending', at },
      { sessionId: 's1', reason: 'ceiling', jobs: 2, outcome: 'ended', at },
    ]);
    expect(ended[0]!.at).toBe(ended[1]!.at);
  });

  it.each([
    ['a leftover it could not end', async () => ({ stopped: true, mayRemain: true })],
    ['a stop Codex refused', async () => Promise.reject(new Error('gone'))],
  ])('says some may still run after %s', async (_, answer: () => Promise<CeilingStop>) => {
    const { work } = tracker(answer);
    work.track([task('cmd-1')]);
    await vi.advanceTimersByTimeAsync(CEILING);
    expect(ended).toMatchObject([
      { reason: 'ceiling', jobs: 1, outcome: 'pending' },
      { reason: 'ceiling', jobs: 1, outcome: 'may-remain' },
    ]);
  });

  it('withdraws its line when every task had just ended on its own', async () => {
    const { work } = tracker(async () => ({ stopped: false, mayRemain: false }));
    work.track([task('cmd-1')]);
    await vi.advanceTimersByTimeAsync(CEILING);
    expect(ended).toMatchObject([{ outcome: 'pending', jobs: 1 }, { jobs: 0 }]);
  });

  it('keeps two turns’ leftovers as two endings', async () => {
    const { work } = tracker(async () => ({ stopped: true, mayRemain: false }));
    work.track([task('cmd-1')]);
    await vi.advanceTimersByTimeAsync(CEILING / 2);
    work.track([task('cmd-2')]);
    await vi.advanceTimersByTimeAsync(CEILING);
    expect(ended.filter((e) => e.outcome === 'ended').map((e) => e.jobs)).toEqual([1, 1]);
  });
});

describe('a pause and a credits unlink', () => {
  const harnesses: Array<ReturnType<typeof makeAppServerHarness>> = [];
  let ended: BackgroundEnding[];
  let dorkHome: string;
  beforeEach(() => {
    ended = [];
    connectBackgroundEndingReporter((e) => void ended.push(e));
    // A credits launch makes its home folder: a throwaway one, never a real home.
    dorkHome = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-end-reports-'));
    vi.stubEnv('DORK_HOME', dorkHome);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    fs.rmSync(dorkHome, { recursive: true, force: true });
    connectBackgroundEndingReporter(undefined);
    await Promise.all(harnesses.splice(0).map((h) => h.pool.shutdown()));
  });
  function harness(options?: Parameters<typeof makeAppServerHarness>[0]) {
    const h = makeAppServerHarness(options);
    harnesses.push(h);
    h.transport.onWake(() => true);
    return h;
  }

  it('reports a pause with its reason, once', async () => {
    const h = harness();
    h.host.home(PERSON_HOME).nextTurn(backgroundCommandTurn('pnpm dev').script);
    await h.run(h.request({ sessionId: 's1' }));
    expect(await h.transport.endSession('s1', 'pause')).toBe(true);
    expect(ended).toMatchObject([
      { sessionId: 's1', reason: 'pause', jobs: 1, outcome: 'pending' },
      { sessionId: 's1', reason: 'pause', jobs: 1 },
    ]);
    expect(ended[1]!.outcome).not.toBe('pending');
    // Nothing left: ending it again reports nothing more.
    expect(await h.transport.endSession('s1', 'pause')).toBe(false);
    expect(ended).toHaveLength(2);
  });

  it('reports nothing for an ending with no reason, or no background work', async () => {
    const h = harness();
    h.host.home(PERSON_HOME).nextTurn(backgroundCommandTurn('pnpm dev').script);
    await h.run(h.request({ sessionId: 's1' }));
    await h.run(h.request({ sessionId: 's2' }));
    await h.transport.endSession('s1');
    await h.transport.endSession('s2', 'pause');
    await new Promise((r) => setTimeout(r, 10));
    expect(ended).toEqual([]);
  });

  it('reports a credits unlink for each chat whose work it ended', async () => {
    const relay: CreditsRelay = {
      issue: () => ({ baseUrl: 'http://127.0.0.1:7/v1', key: 'relay-key-1' }),
      revoke: () => {},
      abortAll: () => {},
      close: async () => {},
    };
    const h = harness({ relay });
    const credits = {
      home: 'credits' as const,
      credits: { baseUrl: 'https://x', token: 'made-up', protocol: 'openai-responses' },
    };
    h.host.home(CREDITS_ENV_HOME).nextTurn(backgroundCommandTurn('pnpm dev').script);
    await h.run(h.request({ sessionId: 's1', launch: credits as never }));
    await h.transport.closeCreditsProcess();
    expect(ended).toMatchObject([
      { sessionId: 's1', reason: 'credits', jobs: 1, outcome: 'pending' },
      { sessionId: 's1', reason: 'credits', jobs: 1 },
    ]);
  });
});
