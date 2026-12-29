/**
 * A person's message to an agent on another computer goes out again after
 * each thing that puts its run back in line (spec `space-computer-contract`
 * §5.2 item 6, §6.5; step W20), through the real hand-over and outbox.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ulid } from 'ulidx';
import type { RemoteStartOutcome } from '../../../core/hub-relay/remote-face/remote-face.js';
import { decideLeftoverRun } from '../../recovery/decide-leftover.js';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';
import { BOOT, HOST, OneComputer } from './one-computer.js';
import { remoteFactsOver } from './remote-fact-fakes.js';

const OTHER_HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH02';
const LATER_BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB02';

let home: OneComputer;
beforeEach(() => {
  home = new OneComputer();
});
afterEach(() => home.close());

describe('a person’s message on another computer goes out again', () => {
  it.each<[string, () => void]>([
    ['a status that does not name its run', () => home.status()],
    [
      'its computer restarted before the turn started',
      () => {
        decideLeftoverRun(home.record.store, home.runId, remoteRunOwner(HOST, BOOT));
        home.bootId = LATER_BOOT;
      },
    ],
  ])('after %s', async (_what, putBack) => {
    await home.handOver();
    expect([home.sent, home.run().status]).toEqual([1, 'starting']);
    putBack();
    expect(home.run().status).toBe('queued');
    expect(home.queue.list(home.chat)).toHaveLength(1);
    home.pass(5_000);
    await home.handOver();
    expect([home.sent, home.run().status]).toEqual([2, 'starting']);
    expect(home.run().ownerEpoch).toBe(remoteRunOwner(HOST, home.bootId));
  });

  it('after its computer’s runtime opened a turn of its own in the chat, once that ends', async () => {
    await home.handOver();
    const { store } = home.record;
    const ports = { hostOfChat: () => HOST, leases: home.leases };
    const own = { runId: ulid(), sessionId: home.chat, runtime: 'codex', runtimeTurnRef: 7 };
    const opened = { ...own, kind: 'started', openedBy: 'runtime' } as const;
    const caller = { hostId: HOST, bootId: BOOT };
    expect(remoteFactsOver(store, ports).apply(opened, caller)).toBe(true);
    expect(home.run().status).toBe('queued');
    home.pass(5_000);
    expect(await home.handOver()).toMatchObject({ kind: 'wait' });
    expect([home.sent, home.run().waitReason]).toEqual([1, 'chat_busy']);
    store.endTurn(store.get(own.runId)!, 'completed');
    await home.handOver();
    expect([home.sent, home.run().status]).toEqual([2, 'starting']);
  });
});

describe('a wait the hand-over itself chose stands', () => {
  const start = () => home.record.effects.openStartOf(home.runId)!;

  it('while its computer is away, and it goes at once when that is back', async () => {
    home.present = false;
    expect(await home.handOver()).toMatchObject({ kind: 'wait' });
    expect(home.run().waitReason).toBe('computer_away');
    expect(start().outcome).toMatchObject({ waiting: 'computer_away' });
    expect(await home.handOver()).toBeUndefined();
    home.present = true;
    home.record.effects.wakeAllStarts();
    await home.handOver();
    expect(home.sent).toBe(1);
  });

  it('while its agent is on another computer, until an agent moves', async () => {
    home.agentOn = OTHER_HOST;
    await home.handOver();
    expect(home.run().waitReason).toBe('bound_elsewhere');
    home.agentOn = HOST;
    home.pass(24 * 3_600_000);
    home.record.effects.wakeAllStarts();
    expect(await home.handOver()).toBeUndefined();
    home.record.effects.wakeAllStarts(true);
    await home.handOver();
    expect(home.sent).toBe(1);
  });

  it.each<[string, RemoteStartOutcome, string]>([
    [
      'its computer refused the start',
      { kind: 'answered', answer: { refused: 'chat_busy' } },
      'chat_busy',
    ],
    ['the start could not be sent', { kind: 'not_sent', why: 'computer_away' }, 'computer_away'],
  ])('after %s', async (_what, outcome, reason) => {
    home.answer = async () => outcome;
    const answer = await home.handOver();
    expect(answer).toMatchObject({ kind: 'wait', outcome: { waiting: reason } });
    expect(home.run()).toMatchObject({ status: 'queued', waitReason: reason });
    expect(start()).toMatchObject({
      state: 'pending',
      availableAt: (answer as { retryAt: number }).retryAt,
      outcome: { waiting: reason },
    });
  });
});
