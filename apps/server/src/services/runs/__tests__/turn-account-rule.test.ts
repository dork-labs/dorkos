import { describe, expect, it } from 'vitest';
import {
  type AccountFact,
  type TurnAccountFacts,
  ACCOUNT_RETRY_MS,
  decideTurnAccount,
  type TurnAccountQuestion,
} from '@dorkos/shared/turn-account';
import { admitAccount } from '../admission.js';
import type { TurnRun } from '../run-store.js';

const NOW = Date.parse('2026-11-30T12:00:00Z');
const IN_ONE_HOUR = '2026-11-30T13:00:00Z';
const IN_TWO_HOURS = '2026-11-30T14:00:00Z';

function account(id: string, extra: Partial<AccountFact> = {}): AccountFact {
  return { id, label: id, main: false, room: 'ok', usableAgainAt: null, liveRuns: 0, ...extra };
}

function facts(
  current: Partial<AccountFact>,
  others: AccountFact[] = [account('orchard')]
): TurnAccountFacts {
  return { ledger: true, chatOpen: false, current: account('meadow', current), others };
}

const agentTurn: TurnAccountQuestion = {
  opensChat: false,
  personsOwn: false,
  protectedStart: false,
  afterLimit: false,
  mainForAgents: false,
  pin: null,
  now: NOW,
};

const OUT = { room: 'out', usableAgainAt: IN_TWO_HOURS } as const;
const meadow = { id: 'meadow', label: 'meadow' };
const orchard = { id: 'orchard', label: 'orchard' };

describe('decideTurnAccount', () => {
  it.each([
    ['nothing is known (another computer, no ledger)', { ledger: false } as const, agentTurn],
    ['the account has room', facts({ room: 'ok' }), agentTurn],
    ['nobody has measured the account', facts({ room: 'unknown' }), agentTurn],
    ['an existing chat is only nearly out', facts({ room: 'nearly-out' }), agentTurn],
  ])('stays when %s', (_, given, question) => {
    expect(decideTurnAccount(given, question)).toEqual({ kind: 'stay' });
  });

  it('starts a new chat elsewhere when its account is nearly out', () => {
    expect(
      decideTurnAccount(facts({ room: 'nearly-out' }), { ...agentTurn, opensChat: true })
    ).toEqual({ kind: 'start-on', to: orchard, from: meadow, why: 'nearly-out' });
  });

  it.each([
    [
      'the task pins it',
      { ...agentTurn, opensChat: true, pin: 'task' as const },
      facts({ room: 'nearly-out' }),
    ],
    [
      "it is a person's own",
      { ...agentTurn, opensChat: true, personsOwn: true },
      facts({ room: 'nearly-out' }),
    ],
    [
      'no other account has room',
      { ...agentTurn, opensChat: true },
      facts({ room: 'nearly-out' }, [account('orchard', { room: 'out' })]),
    ],
  ])('keeps a new chat on a nearly-out account when %s', (_, question, given) => {
    expect(decideTurnAccount(given, question)).toEqual({ kind: 'stay' });
  });

  it.each([
    ['out', facts(OUT), agentTurn, 'out'],
    ['signed out', facts({ room: 'signed-out' }), agentTurn, 'signed-out'],
    [
      'hit a limit on its last turn',
      facts({ room: 'ok' }),
      { ...agentTurn, afterLimit: true },
      'out',
    ],
  ] as const)(
    'continues an existing chat elsewhere when its account is %s',
    (_, given, question, why) => {
      expect(decideTurnAccount(given, question)).toEqual({
        kind: 'continue',
        to: orchard,
        from: meadow,
        why,
      });
    }
  );

  it.each([
    ['the task', 'task'],
    ['a person', 'person'],
  ] as const)('refuses to move a run %s pinned to its account', (_, pin) => {
    expect(decideTurnAccount(facts(OUT), { ...agentTurn, pin })).toEqual({
      kind: 'refuse',
      why: 'out',
      pin,
    });
  });

  it("refuses to move a person's own turn, so the person chooses", () => {
    expect(decideTurnAccount(facts(OUT), { ...agentTurn, personsOwn: true })).toEqual({
      kind: 'refuse',
      why: 'out',
      pin: null,
    });
  });

  it('makes a protected start wait at its own account instead of moving it', () => {
    expect(decideTurnAccount(facts(OUT), { ...agentTurn, protectedStart: true })).toEqual({
      kind: 'wait',
      retryAt: Date.parse(IN_TWO_HOURS),
      resetKnown: true,
      why: 'out',
      onlyMainHadRoom: false,
    });
  });

  it('picks the account with the fewest live runs, ties going to the better ranked', () => {
    const others = [
      account('orchard', { liveRuns: 2 }),
      account('quarry', { liveRuns: 1 }),
      account('harbor', { liveRuns: 1 }),
    ];
    const answer = decideTurnAccount(facts(OUT, others), agentTurn);
    expect(answer).toMatchObject({ kind: 'continue', to: { id: 'quarry' } });
  });

  it('never picks an account that is out, nearly out or signed out', () => {
    const others = [
      account('orchard', { room: 'nearly-out' }),
      account('quarry', { room: 'signed-out' }),
      account('harbor', { room: 'unknown' }),
    ];
    expect(decideTurnAccount(facts(OUT, others), agentTurn)).toMatchObject({
      kind: 'continue',
      to: { id: 'harbor' },
    });
  });

  it('waits until the soonest account is usable again when none has room', () => {
    const others = [account('orchard', { room: 'out', usableAgainAt: IN_ONE_HOUR })];
    expect(decideTurnAccount(facts(OUT, others), agentTurn)).toEqual({
      kind: 'wait',
      retryAt: Date.parse(IN_ONE_HOUR),
      resetKnown: true,
      why: 'out',
      onlyMainHadRoom: false,
    });
  });

  it('waits the default time when no account says when it is usable again', () => {
    const others = [account('orchard', { room: 'signed-out' })];
    expect(decideTurnAccount(facts({ room: 'signed-out' }, others), agentTurn)).toMatchObject({
      kind: 'wait',
      retryAt: NOW + ACCOUNT_RETRY_MS,
      resetKnown: false,
    });
  });

  it('keeps the main sign-in for a person, and says it was the only one with room', () => {
    const others = [account('home', { main: true })];
    expect(decideTurnAccount(facts(OUT, others), agentTurn)).toEqual({
      kind: 'wait',
      retryAt: Date.parse(IN_TWO_HOURS),
      resetKnown: true,
      why: 'out',
      onlyMainHadRoom: true,
    });
  });

  it('moves onto the main sign-in when the setting allows agent work there', () => {
    const others = [account('home', { main: true })];
    expect(
      decideTurnAccount(facts(OUT, others), { ...agentTurn, mainForAgents: true })
    ).toMatchObject({ kind: 'continue', to: { id: 'home' } });
  });

  it('never moves a run onto the account it is already on', () => {
    const others = [account('meadow')];
    expect(decideTurnAccount(facts(OUT, others), agentTurn)).toMatchObject({ kind: 'wait' });
  });
});

describe('admitAccount', () => {
  const KEPT = { mainForAgents: false };
  const outFacts = facts(OUT);
  const runOf = (kind: 'schedule' | 'room' | 'interactive', accountRef: string | null = null) =>
    ({ origin: { kind }, accountRef }) as unknown as TurnRun & { origin: TurnRun['origin'] & {} };

  it.each([
    ['a turn the rule does not decide yet (a room seat, a protected start)', 'room'],
    ["a person's own turn", 'interactive'],
  ] as const)('never moves %s: its hint passes through', (_, kind) => {
    expect(admitAccount(runOf(kind), { accountHint: 'meadow' }, outFacts, NOW, KEPT)).toEqual({
      go: true,
      accountRef: 'meadow',
    });
  });

  it('lets agent work onto the main sign-in only when the setting allows it', () => {
    const mainOnly = facts(OUT, [account('home', { main: true })]);
    expect(admitAccount(runOf('schedule'), {}, mainOnly, NOW, KEPT)).toMatchObject({
      wait: 'account_out',
      onlyMainHadRoom: true,
    });
    expect(
      admitAccount(runOf('schedule'), {}, mainOnly, NOW, { mainForAgents: true })
    ).toMatchObject({ go: true, accountRef: 'home' });
  });

  it('keeps the account a run was already let go on', () => {
    expect(admitAccount(runOf('schedule', 'orchard'), {}, outFacts, NOW, KEPT)).toEqual({
      go: true,
      accountRef: 'orchard',
    });
  });

  it('keeps a chat that already runs on an account on it', () => {
    const open = { ...outFacts, chatOpen: true } as TurnAccountFacts;
    expect(admitAccount(runOf('schedule'), {}, open, NOW, KEPT)).toEqual({
      go: true,
      accountRef: 'meadow',
    });
  });
});
