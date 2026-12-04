/**
 * Admission's account step (DOR-5190) for every kind of agent run that opens a
 * chat, not only a scheduled one: a beat, a spin-off and a message one agent
 * sends another, through the real run record, outbox and `start_turn` handler,
 * and a spin-off handed over now (`hand-over-now.ts`). The computer face is a
 * double that answers the account facts and records what it was handed.
 *
 * With `runtimes.agentsUseMainSignIn` off (its default), none of them lands on
 * the main sign-in, even when it is the only account with room (Security, on
 * #4988). With the setting on, the same run moves there, so the rows tell the
 * setting apart.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AccountFact, TurnAccountFacts } from '@dorkos/shared/turn-account';
import type { StartTurnInput, TurnStartRequest } from '@dorkos/shared/turn-port';
import type { ComputerTurnPort } from '../../session/turn-port/index.js';
import { getRunRecord, installRunRecord, turnPort, uninstallRunRecord } from '../index.js';

const EPOCH = '01BOOTEPOCHACCOUNTKINDS000';
const RESET = '2026-12-01T09:00:00.000Z';

let clock: number;
let mainOn: boolean;
let facts: TurnAccountFacts;
let handed: TurnStartRequest[];

function account(id: string, extra: Partial<AccountFact> = {}): AccountFact {
  return {
    id,
    label: id,
    main: false,
    room: 'ok',
    usableAgainAt: null,
    liveRuns: 0,
    subscription: true,
    ...extra,
  };
}

/** The run's account is out; only the main sign-in has room. */
const ONLY_MAIN_HAS_ROOM: TurnAccountFacts = {
  ledger: true,
  chatOpen: false,
  current: account('meadow', { room: 'out', usableAgainAt: RESET }),
  others: [account('home', { main: true })],
};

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
};

beforeEach(() => {
  clock = Date.parse('2026-11-30T12:00:00.000Z');
  mainOn = false;
  facts = ONLY_MAIN_HAS_ROOM;
  handed = [];
  installRunRecord(createTestDb(), {
    epoch: EPOCH,
    now: () => clock,
    computer: () => face,
    admission: {
      admission: {
        pausedAgent: () => undefined,
        machineFull: () => false,
        mainForAgents: () => mainOn,
      },
    },
  });
});

afterEach(() => {
  uninstallRunRecord();
});

/** One worker pass, and everything it set going. */
async function pass(): Promise<void> {
  await getRunRecord()!.worker.runOnce();
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** An agent's run that opens a new chat, of the given kind. */
function agentRun(origin: StartTurnInput['origin']): StartTurnInput {
  return {
    sessionId: crypto.randomUUID(),
    content: 'Tidy the open threads.',
    origin,
    tier: 'owner',
    runtime: 'claude-code',
    cwd: '/demo/agents/juno',
    accountHint: 'meadow',
    ...(origin.kind === 'chat-message'
      ? { askedByRef: 'dork:chat:3c9e6a7b-1d2f-4b8a-9c0e-5f6a7b8c9d0e' }
      : {}),
    ...(origin.kind === 'heartbeat' ? { unattended: true as const } : {}),
  } as StartTurnInput;
}

describe('the main sign-in is kept for the person, for every kind of agent run', () => {
  it.each([
    ['a spin-off', { kind: 'agent-launch' }],
    ['a message one agent sends another', { kind: 'chat-message' }],
  ] as const)('%s waits rather than land on it', async (_, origin) => {
    const { runId } = turnPort()!.start(agentRun(origin));
    await pass();

    expect(handed).toEqual([]);
    expect(getRunRecord()!.store.get(runId)).toMatchObject({
      status: 'queued',
      waitReason: 'account_out',
      accountRef: null,
      endingDetail: { mainSignInKept: true },
    });
  });

  it('a beat goes where its loop pointed it, never onto the main sign-in', async () => {
    turnPort()!.start(agentRun({ kind: 'heartbeat' }));
    await pass();

    expect(handed.map((request) => request.accountRef)).toEqual(['meadow']);
  });

  it.each([
    ['a spin-off', { kind: 'agent-launch' }],
    ['a message one agent sends another', { kind: 'chat-message' }],
  ] as const)('%s moves onto it once the person lets agents use it', async (_, origin) => {
    mainOn = true;
    turnPort()!.start(agentRun(origin));
    await pass();

    expect(handed.map((request) => request.accountRef)).toEqual(['home']);
  });

  it('a spin-off handed over now waits too, and is handed nowhere', async () => {
    const answer = await getRunRecord()!.handOver(agentRun({ kind: 'agent-launch' }));

    expect(answer).toMatchObject({ kind: 'waiting', waitReason: 'account_out' });
    expect(handed).toEqual([]);

    mainOn = true;
    expect(await getRunRecord()!.handOver(agentRun({ kind: 'agent-launch' }))).toMatchObject({
      kind: 'handed',
    });
    expect(handed.map((request) => request.accountRef)).toEqual(['home']);
  });
});
