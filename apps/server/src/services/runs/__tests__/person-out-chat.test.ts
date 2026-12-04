/**
 * A person's own chat whose account is out (DOR-5190, decided Q3), through the
 * real run record and its hand-overs: the turn is never moved without them and
 * never spent on the out account. It ends `account_out`, the person hears why,
 * and the computer is asked to write the chat's usage limit, so the composer
 * offers the continue choices. The computer face is a double.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type {
  AccountFact,
  ChatAccountOutRequest,
  TurnAccountFacts,
} from '@dorkos/shared/turn-account';
import type { StartTurnInput, TurnStartRequest } from '@dorkos/shared/turn-port';
import type { ComputerTurnPort } from '../../session/turn-port/index.js';
import { continueOnModel, MODEL_CONTINUE_PROMPT } from '../../session/fleet/continue-on-model.js';
import { getRunRecord, installRunRecord, turnPort, uninstallRunRecord } from '../index.js';

const CHAT = '7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const RESET = '2026-12-01T09:00:00.000Z';

let facts: TurnAccountFacts;
let handed: TurnStartRequest[];
let told: ChatAccountOutRequest[];

function account(id: string, extra: Partial<AccountFact> = {}): AccountFact {
  return {
    id,
    label: id === 'meadow' ? 'Personal' : id,
    main: true,
    room: 'ok',
    usableAgainAt: null,
    liveRuns: 0,
    subscription: true,
    ...extra,
  };
}

/** The person's chat is open on `meadow`, which is out; `orchard` has room. */
function openOn(current: Partial<AccountFact>): TurnAccountFacts {
  return {
    ledger: true,
    chatOpen: true,
    current: account('meadow', current),
    others: [account('orchard', { main: false })],
  };
}

const face: ComputerTurnPort = {
  async start(request) {
    handed.push(request);
    return { accepted: true };
  },
  withdraw: () => true,
  holds: () => false,
  removeQueued: () => false,
  stop: async () => undefined,
  stopBackgroundWork: async () => 'unsupported',
  holdsBackgroundWork: async () => false,
  accountFacts: async () => facts,
  async chatAccountOut(request) {
    told.push(request);
  },
};

/** The person types in their own chat. */
function typed(): StartTurnInput {
  return {
    sessionId: CHAT,
    content: 'Where were we?',
    origin: { kind: 'interactive' },
    tier: 'owner',
    runtime: 'claude-code',
    cwd: '/demo/agents/juno',
  } as StartTurnInput;
}

beforeEach(() => {
  facts = openOn({ room: 'out', usableAgainAt: RESET });
  handed = [];
  told = [];
  installRunRecord(createTestDb(), {
    epoch: '01BOOTEPOCHPERSONOUTCHAT00',
    now: () => Date.parse('2026-11-30T12:00:00.000Z'),
    computer: () => face,
    // A turn a test puts in the chat runs as long as the test says.
    ownerHolds: () => true,
  });
});

afterEach(() => {
  uninstallRunRecord();
});

/** The chat's last turn ran into its account's usage limit. */
function endedOnLimit(): void {
  const { store } = getRunRecord()!;
  const run = store.create({
    chatKey: CHAT,
    status: 'running',
    openedBy: 'runtime',
    origin: { kind: 'interactive' },
  });
  store.move(run, 'ended', { ending: 'limited', endedAt: store.stamp() });
}

describe('a person’s own chat whose account is out', () => {
  it('is refused, not moved or spent, and the computer writes the chat’s limit', async () => {
    const answer = await getRunRecord()!.handOver(typed());

    expect(answer).toMatchObject({
      kind: 'refused',
      reason: 'account_out',
      refusal: { message: 'Personal is out of usage. Continue on another account, or wait.' },
    });
    expect(handed).toEqual([]);
    expect(told).toEqual([{ sessionId: CHAT, accountId: 'meadow', resetsAt: RESET }]);
    expect(getRunRecord()!.store.get(answer.runId)).toMatchObject({
      sessionId: CHAT,
      status: 'cancelled',
      endingDetail: expect.objectContaining({ cancelledBecause: 'account_out' }),
    });
  });

  it('is refused the same way when it reaches the worker', async () => {
    const { runId } = turnPort()!.start(typed());
    await getRunRecord()!.worker.runOnce();

    expect(handed).toEqual([]);
    expect(told).toHaveLength(1);
    expect(getRunRecord()!.store.get(runId)).toMatchObject({ status: 'cancelled' });
  });

  it('goes once its account reset, though its last turn ran into the limit', async () => {
    // Limit at 13:00, reset at 15:00, the person types at 16:00: the ledger reads it fine.
    endedOnLimit();
    facts = openOn({});
    await expect(getRunRecord()!.handOver(typed())).resolves.toMatchObject({ kind: 'handed' });
    expect(told).toEqual([]);
  });

  it('lets "Continue on another model" go after a limit on one model’s window', async () => {
    // The weekly Opus window ran out; the person picks another model in the same chat.
    endedOnLimit();
    facts = openOn({ room: 'out', usableAgainAt: RESET, outOnOneModel: true });
    const runtime = { getInternalSessionId: () => undefined, updateSession: async () => true };
    const stored = { sessionId: CHAT, cwd: '/demo/agents/juno', limit: { accountId: 'meadow' } };
    const deps = {
      clientId: 'web-7d1c2f00-0000-4000-8000-000000000002',
      checkModel: async () => null,
      meshCore: undefined,
      roomSessionPlace: undefined,
      turns: { handOver: getRunRecord()!.handOver, port: () => undefined },
    };

    await expect(
      continueOnModel(stored as never, 'other-model', deps, runtime as never)
    ).resolves.toEqual({ sessionId: CHAT });
    expect(handed).toHaveLength(1);
    expect(handed[0]).toMatchObject({ content: MODEL_CONTINUE_PROMPT });
  });

  it('writes no limit while a turn still runs in the chat: that turn meets it itself', async () => {
    getRunRecord()!.store.create({
      chatKey: CHAT,
      status: 'running',
      openedBy: 'runtime',
      origin: { kind: 'interactive' },
    });
    const answer = await getRunRecord()!.handOver({ ...typed(), chatBox: { window: 'win-1' } });
    expect(answer).toMatchObject({ kind: 'refused', reason: 'account_out' });
    expect(told).toEqual([]);
  });

  it('goes as before when its account is only signed out: the runtime says so', async () => {
    facts = openOn({ room: 'signed-out' });
    await expect(getRunRecord()!.handOver(typed())).resolves.toMatchObject({ kind: 'handed' });
    expect(told).toEqual([]);
  });
});
