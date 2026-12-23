/**
 * W9 (DOR-5296): a chat's stop goes through the turn port, and falls back to
 * the runtime only for a turn the port did not start (spec `turns-survive-restarts`
 * §3.6 item 3). Either way the caller's `via` is on the run before anything is
 * asked, and the receipt after, as the callers wrote them before (O18). Real SQLite.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import {
  setComputerTurnPort,
  type ComputerTurnPort,
} from '../../session/turn-port/computer-face.js';
import { installRunRecord, uninstallRunRecord } from '../index.js';
import { stopChatTurn } from '../intents/stop-chat-turn.js';
import { turnFacts } from '../../session/turn-port/facts.js';
import type { RunStore, TurnRun } from '../run-store.js';

const CHAT = 'chat-demo-stop-through-port';
const ACKED: InterruptReceipt = { outcome: 'acked', runtime: 'test-mode' };

let runs: RunStore;
let portStop: ReturnType<typeof vi.fn<(runId: string) => Promise<InterruptReceipt | undefined>>>;
const runtime = { interruptQuery: vi.fn(async (): Promise<InterruptReceipt> => ACKED) };

beforeEach(() => {
  // `ownerHolds` keeps this boot's run live, as a turn this process runs is.
  runs = installRunRecord(createTestDb(), {
    epoch: '01BOOTAAAAAAAAAAAAAAAAAAAA',
    ownerHolds: () => true,
  });
  portStop = vi.fn(async () => undefined);
  setComputerTurnPort({ stop: portStop } as unknown as ComputerTurnPort);
  runtime.interruptQuery.mockClear();
});

afterEach(() => {
  setComputerTurnPort(undefined);
  uninstallRunRecord();
});

/** A `running` run of the chat, by legal moves only. */
function runningRun(): TurnRun {
  let run = runs.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  run = runs.move(run, 'starting', runs.lease());
  run = runs.move(run, 'started', { runtime: 'test-mode', runtimeTurnRef: 1 });
  return runs.move(run, 'running');
}

describe('stopChatTurn', () => {
  it('stops a run the port started through the computer face, never the runtime', async () => {
    const run = runningRun();
    portStop.mockResolvedValue(ACKED);

    await expect(stopChatTurn(CHAT, { via: 'pause' }, runtime)).resolves.toEqual(ACKED);

    expect(portStop).toHaveBeenCalledWith(run.id);
    expect(runtime.interruptQuery).not.toHaveBeenCalled();
    expect(runs.get(run.id)?.endingDetail.stopRequests).toEqual([
      expect.objectContaining({ via: 'pause', outcome: 'acked' }),
    ]);
    expect(turnFacts()?.dispatcher.anyStopAsked(run.id)).toBe(true);
  });

  it('asks the runtime for a turn the port did not start, and records the same way', async () => {
    const run = runningRun();

    await expect(stopChatTurn(CHAT, { via: 'stop' }, runtime)).resolves.toEqual(ACKED);

    expect(runtime.interruptQuery).toHaveBeenCalledWith(CHAT);
    expect(runs.get(run.id)?.endingDetail.stopRequests).toEqual([
      expect.objectContaining({ via: 'stop', outcome: 'acked' }),
    ]);
  });

  it('asks the runtime when the chat has no run at all', async () => {
    await expect(stopChatTurn(CHAT, { via: 'stop' }, runtime)).resolves.toEqual(ACKED);
    expect(portStop).not.toHaveBeenCalled();
    expect(runtime.interruptQuery).toHaveBeenCalledWith(CHAT);
  });

  it('records a stop that threw as failed, and passes the throw on', async () => {
    const run = runningRun();
    const boom = new Error('the runtime went away');

    await expect(stopChatTurn(CHAT, { via: 'pause' }, () => Promise.reject(boom))).rejects.toBe(
      boom
    );

    expect(runs.get(run.id)?.endingDetail.stopRequests).toEqual([
      expect.objectContaining({ via: 'pause', outcome: 'failed' }),
    ]);
    // A stop that never reached the runtime counts as no stop.
    expect(turnFacts()?.dispatcher.anyStopAsked(run.id)).toBe(false);
  });

  it('with underWayOnly, writes nothing on a run still starting', async () => {
    let run = runs.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
    run = runs.move(run, 'starting', runs.lease());

    await stopChatTurn(CHAT, { via: 'stop', underWayOnly: true }, runtime);

    expect(runtime.interruptQuery).toHaveBeenCalledWith(CHAT);
    expect(runs.get(run.id)?.endingDetail.stopRequests).toBeUndefined();
  });
});
