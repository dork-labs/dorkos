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
