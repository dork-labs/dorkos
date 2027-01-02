/**
 * The account a person picked for a chat, carried by the run record until a
 * turn of that chat finishes (DOR-5849). Only a chat's first send names the
 * pick. The computer face is a double that records what it was handed.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { RunEnding, StartTurnInput, TurnStartRequest } from '@dorkos/shared/turn-port';
import type { TurnAccountFactsQuestion } from '@dorkos/shared/turn-account';
import type { ComputerTurnPort } from '../../session/turn-port/index.js';
import { getRunRecord, installRunRecord, turnPort, uninstallRunRecord } from '../index.js';

const CHAT = '5f0c1d2e-3b4a-4c5d-8e6f-7a8b9c0d1e2f';

let handed: TurnStartRequest[];
let asked: TurnAccountFactsQuestion[];
let refuseNext: boolean;

const face: ComputerTurnPort = {
  async start(request) {
    handed.push(request);
    if (!refuseNext) return { accepted: true };
    refuseNext = false;
    return { refused: 'start_failed' };
  },
  withdraw: () => true,
  holds: () => false,
  removeQueued: () => false,
  stop: async () => undefined,
  stopBackgroundWork: async () => 'unsupported',
  holdsBackgroundWork: async () => false,
  async accountFacts(question) {
    asked.push(question);
    return { ledger: false };
  },
};

/** The person sends in their own chat, naming an account only when they picked one. */
function typed(accountHint?: string): StartTurnInput {
  return {
    sessionId: CHAT,
    content: 'What is the total?',
    origin: { kind: 'interactive' },
    tier: 'owner',
    runtime: 'claude-code',
    cwd: '/demo/agents/juno',
    ...(accountHint !== undefined ? { accountHint } : {}),
  } as StartTurnInput;
}

/** An earlier turn of the chat, on `meadow`, that ended this way. */
function earlier(ending: RunEnding, origin: StartTurnInput['origin'] = { kind: 'interactive' }) {
  const { store } = getRunRecord()!;
  const run = store.create({ chatKey: CHAT, status: 'running', openedBy: 'caller', origin });
  store.annotate(run.id, { accountRef: 'meadow' });
  store.move(run, 'ended', { ending, endedAt: store.stamp() });
}

/** The account the last hand-over named. */
const wentOn = () => handed.at(-1)?.accountRef;

beforeEach(() => {
  handed = [];
  asked = [];
  refuseNext = false;
  installRunRecord(createTestDb(), {
    epoch: '01BOOTEPOCHKEPTPICK0000000',
    now: () => Date.parse('2026-11-30T12:00:00.000Z'),
    computer: () => face,
    ownerHolds: () => true,
  });
});

afterEach(() => {
  uninstallRunRecord();
});

describe('a send that names no account', () => {
  it('goes on the account picked for the chat when the first start was refused', async () => {
    refuseNext = true;
    await getRunRecord()!.handOver(typed('meadow'));
    await getRunRecord()!.handOver(typed());

    expect(asked.at(-1)).toMatchObject({ accountHint: 'meadow' });
    expect(handed.map((request) => request.accountRef)).toEqual(['meadow', 'meadow']);
  });

  it.each(['failed', 'limited', 'stopped', 'process_died'] as const)(
    'goes on the picked account after a first turn that ended %s',
    async (ending) => {
      earlier(ending);
      await getRunRecord()!.handOver(typed());
      expect(wentOn()).toBe('meadow');
    }
  );

  it('goes on the picked account when the worker hands it over', async () => {
    earlier('failed');
    turnPort()!.start(typed());
    await getRunRecord()!.worker.runOnce();
    expect(wentOn()).toBe('meadow');
  });

  it('goes on a newer pick, and keeps that one from then on', async () => {
    earlier('failed');
    refuseNext = true;
    await getRunRecord()!.handOver(typed('orchard'));
    expect(wentOn()).toBe('orchard');
    await getRunRecord()!.handOver(typed());
    expect(wentOn()).toBe('orchard');
  });

  it('names none once a turn finished: the chat’s own account answers from then on', async () => {
    earlier('completed');
    await getRunRecord()!.handOver(typed());
    expect(handed).toHaveLength(1);
    expect(wentOn()).toBeUndefined();
  });

  it('does not keep an account the account rule chose: nobody picked it', async () => {
    earlier('failed', { kind: 'heartbeat' } as StartTurnInput['origin']);
    await getRunRecord()!.handOver(typed());
    expect(handed).toHaveLength(1);
    expect(wentOn()).toBeUndefined();
  });
});
