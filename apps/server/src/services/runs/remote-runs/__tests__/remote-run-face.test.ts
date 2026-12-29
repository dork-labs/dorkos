/**
 * @vitest-environment node
 *
 * A remote run's stop and answer, routed to its computer (spec
 * `space-computer-contract` §5.2, §6.1, §6.4 "Stop"; W16), on a real run
 * record:
 *
 * - **O15:** the Stop button on a remote chat with two waiting messages
 *   empties the home's queue and stops the run through its computer.
 * - **O9 (the home's half):** a `closed` receipt from the computer ends the
 *   run `stopped`; the stop request was written before the stop went (D7's
 *   "in `ending_detail` before the first send"), so recovery continues nothing.
 * - **Only while the run is that computer's:** a receipt that comes after the
 *   run changed owner or was sent again writes no `stopped`; a run whose
 *   computer the home cannot reach is never stopped at this Mac.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import { interruptSessionChat } from '../../../../routes/session-interrupt.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { setRemoteQueueSeat } from '../../../session/remote-queue/remote-queue-seat.js';
import type { ComputerTurnPort } from '../../../session/turn-port/index.js';
import type { RemoteStartDeps } from '../../effects/handlers/start-remote.js';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../../index.js';
import type { RunStore, TurnRun } from '../../run-store.js';
import { stopChatTurn } from '../../intents/stop-chat-turn.js';
import { answerChatTurn } from '../../intents/answer-chat-turn.js';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';
import { RemoteChatQueue } from '../remote-chat-queue.js';
import { clearRemoteRows } from '../remote-row-changes.js';
import { RemoteLeases } from '../remote-lease.js';
import {
  installRemoteRunRouting,
  stopRemoteRun,
  type RemoteRunControls,
} from '../remote-run-face.js';

const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const CLOSED: InterruptReceipt = { outcome: 'closed', runtime: 'claude-code' };

let store: RunStore;
let queue: RemoteChatQueue;
let leases: RemoteLeases;
let asked: { op: 'stop' | 'answer'; runId: string; requests: number }[];
let controls: RemoteRunControls | null;
let routedHosts: string[];
/** The chat's runtime: a forwarding runtime, which refuses every turn member. */
const forwarding = {
  type: 'remote:01KJXYKJYW4N8QGQ5W4GB6YH01:claude-code',
  interruptQuery: () => {
    throw new Error('REMOTE_TURNS_USE_TURN_PORT');
  },
  approveTool: () => {
    throw new Error('REMOTE_TURNS_USE_TURN_PORT');
  },
  hasSession: () => true,
} as unknown as AgentRuntime;

beforeEach(() => {
  const db = createTestDb();
  store = installRunRecord(db, {
    epoch: 'home-boot',
    ownerHolds: () => true,
    // The port's own stop, as a home's startup supplies it; no run here is handed over.
    remote: { stopRun: stopRemoteRun } as unknown as RemoteStartDeps,
  });
  queue = new RemoteChatQueue(db);
  leases = new RemoteLeases(() => 0);
  asked = [];
  routedHosts = [];
  controls = {
    stop: async (runId) => {
      asked.push({ op: 'stop', runId, requests: requestsOn(runId) });
      return CLOSED;
    },
    answer: async (runId) => {
      asked.push({ op: 'answer', runId, requests: requestsOn(runId) });
      return true;
    },
    isLive: () => 'live',
  };
  installRemoteRunRouting({
    leases,
    controlsOf: (hostRef) => {
      routedHosts.push(hostRef);
      return controls;
    },
  });
  setRemoteQueueSeat({
    owns: (sessionId) => sessionId === CHAT,
    list: (sessionId) => queue.list(sessionId),
    edit: (sessionId, id, edit) => queue.edit(sessionId, id, edit),
    remove: (sessionId, id) => queue.remove(sessionId, id),
    clear: (sessionId) => clearRemoteRows(undefined, queue, sessionId),
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  installRemoteRunRouting(null);
  setRemoteQueueSeat(undefined);
  uninstallRunRecord();
});

/** How many stop requests the run's record holds now. */
const requestsOn = (runId: string) => store.get(runId)?.endingDetail.stopRequests?.length ?? 0;

/** A run of the chat that another computer's boot runs: sent, `started`. */
function remoteRun(): TurnRun {
  const queued = store.create({
    chatKey: CHAT,
    status: 'queued',
    openedBy: 'caller',
    origin: null,
  });
  const starting = store.move(queued, 'starting', {
    ownerEpoch: remoteRunOwner(HOST, BOOT),
    leaseUntil: null,
  });
  leases.lease(starting.id);
  return store.move(starting, 'started', { startedAt: store.stamp() });
}

describe('the Stop button on a remote chat (O15)', () => {
  it('empties the home’s queue and stops the run through its computer, once', async () => {
    const run = remoteRun();
    queue.enqueue({ id: 'm1', sessionId: CHAT, content: 'And then the tests.' });
    queue.enqueue({ id: 'm2', sessionId: CHAT, content: 'And the docs.' });
    vi.spyOn(runtimeRegistry, 'resolveForSession').mockResolvedValue(forwarding);
    const answer = await interruptSessionChat(CHAT);
    expect(answer.receipt).toEqual(CLOSED);
    expect(answer.cancelledQueued.map((row) => row.id)).toEqual(['m1', 'm2']);
    expect(queue.list(CHAT)).toEqual([]);
    expect(asked).toEqual([{ op: 'stop', runId: run.id, requests: 1 }]);
    expect(routedHosts).toEqual([HOST]);
  });
});

describe('a remote run’s stop (O9, the home’s half)', () => {
  it('ends the run stopped on a closed receipt, the request written before the stop went', async () => {
    const run = remoteRun();
    await expect(stopChatTurn(CHAT, { via: 'stop' }, forwarding)).resolves.toEqual(CLOSED);
    // The request was on the run when the computer was asked (D7).
    expect(asked).toEqual([{ op: 'stop', runId: run.id, requests: 1 }]);
    expect(store.get(run.id)).toMatchObject({ ending: 'stopped' });
    expect(store.get(run.id)?.endingDetail.stopRequests).toEqual([
      expect.objectContaining({ via: 'stop', outcome: 'closed' }),
    ]);
  });

  it('writes no stopped for a receipt that came after the run was sent again', async () => {
    const run = remoteRun();
    controls!.stop = async (runId) => {
      leases.lease(runId);
      return CLOSED;
    };
    await expect(stopChatTurn(CHAT, { via: 'stop' }, forwarding)).resolves.toMatchObject({
      outcome: 'unconfirmed',
    });
    expect(store.get(run.id)?.ending).not.toBe('stopped');
  });

  it('writes no stopped for a receipt that came after the run changed owner', async () => {
    const run = remoteRun();
    controls!.stop = async (runId) => {
      store.annotate(runId, { ownerEpoch: remoteRunOwner(HOST, '01KJXYKJYW4N8QGQ5W4GB6YB09') });
      return CLOSED;
    };
    await stopChatTurn(CHAT, { via: 'stop' }, forwarding);
    expect(store.get(run.id)?.ending).not.toBe('stopped');
  });

  it('never stops a remote run at this Mac: unreachable, its stop is unconfirmed', async () => {
    remoteRun();
    controls = null;
    await expect(stopChatTurn(CHAT, { via: 'stop' }, forwarding)).resolves.toEqual({
      outcome: 'unconfirmed',
      runtime: 'unknown',
    });
  });

  it('stops through the port’s own stop too: a pause or DorkOS’s own stop', async () => {
    const run = remoteRun();
    const record = getRunRecord()!;
    await expect(record.port.stop(run.id, 'dork:system:dorkos')).resolves.toEqual(CLOSED);
    expect(store.get(run.id)?.ending).toBe('stopped');
  });

  it.each([
    ['the whole turn', undefined],
    ['one item of it', 'item-1'],
  ])(
    'never asks this Mac to stop %s when startup supplied no way there: unconfirmed',
    async (_what, backgroundWorkId) => {
      const askedHere: string[] = [];
      const mac = {
        stop: async (runId: string) => {
          askedHere.push(runId);
          return CLOSED;
        },
      } as unknown as ComputerTurnPort;
      store = installRunRecord(createTestDb(), {
        epoch: 'home-boot',
        ownerHolds: () => true,
        computer: () => mac,
      });
      const run = remoteRun();
      const receipt = await getRunRecord()!.port.stop(run.id, undefined, backgroundWorkId);
      expect(askedHere).toEqual([]);
      expect(receipt).toEqual({ outcome: 'unconfirmed', runtime: 'unknown' });
      expect(store.get(run.id)?.ending).not.toBe('stopped');
      // A task stop leaves the run's own record alone; a turn's keeps its request and receipt.
      expect(store.get(run.id)?.endingDetail.stopRequests).toEqual(
        backgroundWorkId
          ? undefined
          : [expect.objectContaining({ via: 'stop', outcome: 'unconfirmed' })]
      );
    }
  );
});

describe('a remote run’s answer', () => {
  it('goes to its computer, never to the chat’s runtime', async () => {
    const run = remoteRun();
    const yes = { kind: 'tool', approved: true } as const;
    await expect(answerChatTurn(CHAT, 'toolu_1', yes, forwarding)).resolves.toBe(true);
    expect(asked).toEqual([{ op: 'answer', runId: run.id, requests: 0 }]);
  });

  it.each<[string, (runId: string) => void]>([
    ['was sent again', (runId) => void leases.lease(runId)],
    [
      'changed owner',
      (runId) =>
        void store.annotate(runId, {
          ownerEpoch: remoteRunOwner(HOST, '01KJXYKJYW4N8QGQ5W4GB6YB09'),
        }),
    ],
  ])('is not taken as applied when the run %s before its computer said so', async (_why, move) => {
    remoteRun();
    controls!.answer = async (runId) => {
      move(runId);
      return true;
    };
    const yes = { kind: 'tool', approved: true } as const;
    await expect(answerChatTurn(CHAT, 'toolu_1', yes, forwarding)).resolves.toBe(false);
  });

  it('is refused when its computer cannot be reached', async () => {
    remoteRun();
    controls = null;
    const yes = { kind: 'tool', approved: true } as const;
    await expect(answerChatTurn(CHAT, 'toolu_1', yes, forwarding)).resolves.toBe(false);
  });
});
