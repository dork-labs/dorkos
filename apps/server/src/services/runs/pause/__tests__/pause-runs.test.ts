/**
 * A pause's stop in space code (spec `computer-side-starts-alone` §5.6, §4.4;
 * Security M1a, conditions 4 and 5). Real SQLite; the computer is a double.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { RunStore, type TurnRun } from '../../run-store.js';
import { pauseRunsOf, type PauseFace, type PauseOrder } from '../pause-runs.js';
import { installRemoteRunRouting, stopRemoteRun } from '../../remote-runs/remote-run-face.js';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';

const BOOT = '01BOOTAAAAAAAAAAAAAAAAAAAA';
const SCOUT = '01SCOUTAGENTULID0000000000';
const OTHER = '01OTHERAGENTULID0000000000';
const ORDER: PauseOrder = {
  agentId: SCOUT,
  name: 'Scout',
  pausedAt: '2026-12-01T09:00:00.000Z',
  home: '/projects/scout',
  by: 'dork:person:install:made-up',
};
const BY = ORDER.by;

let db: Db;
let store: RunStore;

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: BOOT });
});

/** A `running` run of one agent in its own chat, by legal moves only. */
function runningRun(chatKey: string, agentId: string): TurnRun {
  let run = store.create({ chatKey, status: 'queued', openedBy: 'caller', origin: null, agentId });
  run = store.move(run, 'starting', store.lease());
  run = store.move(run, 'started', { runtime: 'test-mode', runtimeTurnRef: 1 });
  return store.move(run, 'running');
}

function pauseRequests(runId: string) {
  return (store.get(runId)?.endingDetail.stopRequests ?? []).filter((r) => r.via === 'pause');
}

describe('a pause’s stop, in the space’s order', () => {
  it('writes the stop request before the computer is asked, then its receipt', async () => {
    const run = runningRun('chat-demo-scout', SCOUT);
    const seen: string[] = [];
    const computer: PauseFace = {
      async pause(_pause, runIds) {
        // The request is on the run before the computer hears anything (§4.4).
        seen.push(`asked:${pauseRequests(run.id).length}:${pauseRequests(run.id)[0]?.outcome}`);
        return { runs: runIds.map((runId) => ({ runId, outcome: 'acked' })) };
      },
    };
    const result = await pauseRunsOf({ store }, computer, ORDER);
    expect(seen).toEqual(['asked:1:undefined']);
    expect(pauseRequests(run.id)).toEqual([expect.objectContaining({ outcome: 'acked', by: BY })]);
    expect(store.get(run.id)?.ending).toBe('stopped');
    expect([...result.stoppedChats]).toEqual(['chat-demo-scout']);
  });

  it('a computer that ignores the pause still leaves the request the space wrote', async () => {
    const run = runningRun('chat-demo-scout', SCOUT);
    const ignoring: PauseFace = { pause: async () => ({ runs: [] }) };
    await pauseRunsOf({ store }, ignoring, ORDER);
    expect(pauseRequests(run.id)).toHaveLength(1);
    await pauseRunsOf({ store }, undefined, ORDER);
    expect(pauseRequests(run.id)).toHaveLength(2);
  });

  it('still tells the computer when the space cannot write its stop requests', async () => {
    runningRun('chat-demo-scout', SCOUT);
    vi.spyOn(store, 'liveRuns').mockImplementation(() => {
      throw new Error('database is locked');
    });
    const told: string[] = [];
    const computer: PauseFace = {
      pause: async (pause, runIds) => (
        told.push(`${pause.agentId}:${runIds.length}`),
        { runs: [] }
      ),
    };
    await pauseRunsOf({ store }, computer, ORDER);
    expect(told).toEqual([`${SCOUT}:0`]);
  });

  it('leaves other agents’ runs alone, and writes no receipt on a run it did not ask', async () => {
    const mine = runningRun('chat-demo-scout', SCOUT);
    const theirs = runningRun('chat-demo-other', OTHER);
    const overreaching: PauseFace = {
      pause: async () => ({ runs: [{ runId: theirs.id, outcome: 'acked' }] }),
    };
    const result = await pauseRunsOf({ store }, overreaching, ORDER);
    expect(pauseRequests(mine.id)).toHaveLength(1);
    expect(pauseRequests(theirs.id)).toHaveLength(0);
    expect(store.get(theirs.id)?.ending).not.toBe('stopped');
    expect(result.stoppedChats.size).toBe(0);
  });
});

describe('a pause of an agent with a run on another computer (O20, W16)', () => {
  const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
  const REMOTE_BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
  afterEach(() => installRemoteRunRouting(null));

  /** A started run of the agent, owned by the other computer's boot. */
  function awayRun(): TurnRun {
    let away = store.create({
      chatKey: 'chat-away',
      status: 'queued',
      openedBy: 'caller',
      origin: null,
      agentId: SCOUT,
    });
    away = store.move(away, 'starting', {
      ownerEpoch: remoteRunOwner(HOST, REMOTE_BOOT),
      leaseUntil: null,
    });
    return store.move(away, 'started', { startedAt: store.stamp() });
  }

  it('stops the remote run through its computer, and asks this Mac only about its own', async () => {
    const here = runningRun('chat-here', SCOUT);
    const away = awayRun();
    const stopped: string[] = [];
    installRemoteRunRouting({
      leases: { currentSend: () => undefined },
      controlsOf: () => ({
        stop: async (runId) => {
          stopped.push(`${runId}:${pauseRequests(runId).length}`);
          return { outcome: 'closed', runtime: 'claude-code' };
        },
        answer: async () => false,
        isLive: () => 'unknown',
      }),
    });
    const toldMac: string[][] = [];
    const computer: PauseFace = {
      async pause(_pause, runIds) {
        toldMac.push([...runIds]);
        return { runs: runIds.map((runId) => ({ runId, outcome: 'acked' })) };
      },
    };
    const remote = { stopRun: stopRemoteRun };
    const result = await pauseRunsOf({ store, remote }, computer, ORDER);
    expect(toldMac).toEqual([[here.id]]);
    expect(stopped).toEqual([`${away.id}:1`]);
    expect(pauseRequests(away.id)).toEqual([
      expect.objectContaining({ outcome: 'closed', by: BY }),
    ]);
    expect(store.get(away.id)?.ending).toBe('stopped');
    expect([...result.stoppedChats].sort()).toEqual(['chat-away', 'chat-here']);
  });

  it('never asks this Mac about it when startup supplied no way there: unconfirmed', async () => {
    const away = awayRun();
    const toldMac: string[][] = [];
    const computer: PauseFace = {
      async pause(_pause, runIds) {
        toldMac.push([...runIds]);
        return { runs: runIds.map((runId) => ({ runId, outcome: 'acked' })) };
      },
    };
    const result = await pauseRunsOf({ store }, computer, ORDER);
    expect(toldMac).toEqual([[]]);
    expect(pauseRequests(away.id)).toEqual([
      expect.objectContaining({ outcome: 'unconfirmed', by: BY }),
    ]);
    expect(store.get(away.id)?.ending).not.toBe('stopped');
    expect(result.stoppedChats.size).toBe(0);
  });
});
