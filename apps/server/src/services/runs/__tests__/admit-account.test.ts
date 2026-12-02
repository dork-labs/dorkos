/**
 * Admission's account step (DOR-5190): which kinds of run the rule decides,
 * and what admission does with its answer. The rule's own rows sit beside it
 * in `@dorkos/shared/turn-account`.
 */
import { describe, expect, it } from 'vitest';
import type { AccountFact, TurnAccountFacts } from '@dorkos/shared/turn-account';
import { admitAccount } from '../admission.js';
import type { TurnRun } from '../run-store.js';

const NOW = Date.parse('2026-11-30T12:00:00Z');
const OUT = { room: 'out', usableAgainAt: '2026-11-30T14:00:00Z' } as const;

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

function facts(
  current: Partial<AccountFact>,
  others: AccountFact[] = [account('orchard')]
): TurnAccountFacts {
  return { ledger: true, chatOpen: false, current: account('meadow', current), others };
}

describe('admitAccount', () => {
  const KEPT = { mainForAgents: false };
  const outFacts = facts(OUT);
  const runOf = (
    kind: 'schedule' | 'room' | 'interactive' | 'chat-message' | 'heartbeat' | 'account-handoff',
    accountRef: string | null = null
  ) =>
    ({ origin: { kind }, accountRef }) as unknown as TurnRun & { origin: TurnRun['origin'] & {} };

  it.each([
    ['a turn the rule does not decide (a carry-over’s own start)', 'account-handoff'],
    ["a person's own turn", 'interactive'],
  ] as const)('never moves %s: its hint passes through', (_, kind) => {
    expect(admitAccount(runOf(kind), { accountHint: 'meadow' }, outFacts, NOW, KEPT)).toEqual({
      go: true,
      accountRef: 'meadow',
    });
  });

  // DOR-5190: a room seat's turn goes through the rule like any agent turn.
  it('starts a room seat’s new chat on another account when its own is out', () => {
    expect(
      admitAccount(runOf('room'), { accountHint: 'meadow' }, outFacts, NOW, KEPT)
    ).toMatchObject({
      go: true,
      accountRef: 'orchard',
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

  // DOR-5190: a chat never changes account; its work goes on in a new chat.
  describe('a run whose chat already runs on an account', () => {
    const openOn = (current: Partial<AccountFact>, others = [account('orchard')]) =>
      ({ ...facts(current, others), chatOpen: true }) as TurnAccountFacts;

    it.each([
      ['has room', {}],
      ['is only nearly out', { room: 'nearly-out' as const }],
    ])('keeps it on that account when it %s', (_, current) => {
      expect(admitAccount(runOf('schedule'), {}, openOn(current), NOW, KEPT)).toEqual({
        go: true,
        accountRef: 'meadow',
      });
    });

    it.each([
      ['out', OUT, 'out'],
      ['signed out', { room: 'signed-out' as const }, 'signed-out'],
    ] as const)('carries its work on in a new chat when its account is %s', (_, current, why) => {
      expect(admitAccount(runOf('chat-message'), {}, openOn(current), NOW, KEPT)).toEqual({
        continueIn: {
          from: { id: 'meadow', label: 'meadow' },
          to: { id: 'orchard', label: 'orchard' },
          why,
          resetsAt: 'usableAgainAt' in current ? current.usableAgainAt : null,
        },
      });
    });

    it('waits when no other account can take it, and a pinned run ends saying so', () => {
      const alone = openOn(OUT, [account('orchard', { room: 'out' })]);
      expect(admitAccount(runOf('chat-message'), {}, alone, NOW, KEPT)).toMatchObject({
        wait: 'account_out',
        waitsOn: 'meadow',
      });
      expect(
        admitAccount(
          runOf('schedule'),
          { task: { accountPinned: true } } as never,
          openOn(OUT),
          NOW,
          KEPT
        )
      ).toMatchObject({ refuse: 'account_pinned' });
    });

    it('keeps a beat’s open chat on its account: its loop starts a fresh chat itself', () => {
      expect(admitAccount(runOf('heartbeat'), {}, openOn(OUT), NOW, KEPT)).toEqual({
        go: true,
        accountRef: 'meadow',
      });
    });
  });
});
