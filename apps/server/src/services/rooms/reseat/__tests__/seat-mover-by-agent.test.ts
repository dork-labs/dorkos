/**
 * An agent moving its own seat (DOR-3145): The owner's limits, each pinned in both
 * directions, and the accounts it is offered.
 */
import { describe, expect, it } from 'vitest';
import { SIGNED_OUT_REASON, type RankedAccount } from '../../../core/usage/account-ranking.js';
import type { SeatMoverDeps } from '../seat-mover.js';
import { mover, row, SEAT } from './seat-mover.fixture.js';

// DOR-3145: The owner's limits on an agent moving its own seat. Each is pinned in both directions.
describe('an agent moving its own seat (byHand, byAgent)', () => {
  const AGENT = { by: 'Ana', hideAccounts: false, byAgent: true as const };

  /** A mover whose seat runs on `claude4` at `used`% of its 5-hour window. */
  function at(
    used: number | null,
    ranking: RankedAccount[] = [row('claude4'), row('claude3')],
    extra: Partial<SeatMoverDeps> = {}
  ) {
    const own = row('claude4', { fiveHour: used ?? 0 });
    if (used === null) (own.usage.windows[0] as { usedPct: number | null }).usedPct = null;
    return mover({
      ranking: async () => ranking,
      accountOf: async () => ({ id: 'claude4', label: 'claude4', usage: own.usage }),
      ...extra,
    });
  }

  // Red when: the 80% check is removed. The owner's first limit.
  it('is refused below 80% of its account, and allowed at 80%', async () => {
    expect(await at(79).m.byHand(SEAT, AGENT)).toEqual({ refused: 'not-low-enough' });
    const ok = at(80);
    expect(await ok.m.byHand(SEAT, AGENT)).toMatchObject({
      reason: { kind: 'by-hand', by: 'Ana' },
    });
    expect(ok.m.pendingLaunch('room-1', 'ana', 'new-seat')).toMatchObject({
      accountHint: 'claude3',
    });
  });

  // DOR-3589: a usage reading that is missing is a reason not to move, never to move.
  it('is refused when its account’s usage cannot be read, at all or in any watched window', async () => {
    expect(await at(null).m.byHand(SEAT, AGENT)).toEqual({ refused: 'usage-unknown' });
    const unread = mover({ accountOf: async () => ({ id: 'claude4', label: null, usage: null }) });
    expect(await unread.m.byHand(SEAT, AGENT)).toEqual({ refused: 'usage-unknown' });
    const nameless = mover({
      accountOf: async () => ({
        id: null,
        label: null,
        usage: row('claude4', { fiveHour: 99 }).usage,
      }),
    });
    expect(await nameless.m.byHand(SEAT, AGENT)).toEqual({ refused: 'usage-unknown' });
  });

  // A reading whose window has reset is not current: it counts as none, so the agent stays.
  it('is refused when its only reading is from a window that has expired', async () => {
    const own = row('claude4', { fiveHour: 99 });
    (own.usage.windows[0] as { expired: boolean }).expired = true;
    const { m } = mover({
      accountOf: async () => ({ id: 'claude4', label: 'claude4', usage: own.usage }),
    });
    expect(await m.byHand(SEAT, AGENT)).toEqual({ refused: 'usage-unknown' });
  });

  it('never applies the 80% limit to a person', async () => {
    expect(await at(10).m.byHand(SEAT, { by: 'Dalton', hideAccounts: false })).toMatchObject({
      reason: { kind: 'by-hand', by: 'Dalton' },
    });
  });

  // Red when: the main-account filter is removed. The owner's third limit, whatever the id.
  it('never moves onto the main account, named or as the best pick', async () => {
    const main = { ...row('claude', { fiveHour: 0 }), isDefault: true as const };
    const implicit = row('default', { fiveHour: 0 });
    const onlyMain = at(90, [row('claude4'), main, implicit]);
    expect(await onlyMain.m.byHand(SEAT, { ...AGENT, accountId: 'claude' })).toBeNull();
    expect(await onlyMain.m.byHand(SEAT, { ...AGENT, accountId: 'default' })).toBeNull();
    expect(await onlyMain.m.byHand(SEAT, AGENT)).toBeNull();

    const withOther = at(90, [row('claude4'), main, row('claude3', { fiveHour: 50 })]);
    await withOther.m.byHand(SEAT, AGENT);
    expect(withOther.m.pendingLaunch('room-1', 'ana', 'new-seat')).toMatchObject({
      accountHint: 'claude3',
    });
  });

  // DOR-5190: the same filter the account rule picks by; the person's switch lets agents onto main.
  it('moves onto the main account only when the person allows agents there; a person may name it', async () => {
    const main = { ...row('claude', { fiveHour: 0 }), isDefault: true as const };
    const ranking = [row('claude4'), main];
    const moved = { reason: { kind: 'by-hand', to: 'claude' } };
    const allowed = at(90, ranking, { mainForAgents: () => true });
    expect(await allowed.m.byHand(SEAT, AGENT)).toMatchObject(moved);
    const person = { by: 'Dalton', hideAccounts: false, accountId: 'claude' };
    expect(await at(90, ranking).m.byHand(SEAT, person)).toMatchObject(moved);
  });

  // Red when: an agent naming a kept-out account is let through. A person still may.
  it('never moves onto an account kept out of automatic moves, even when it names one', async () => {
    const ranking = [row('claude4'), row('claude-ab1', { noAutoMove: true, fiveHour: 0 })];
    expect(await at(90, ranking).m.byHand(SEAT, { ...AGENT, accountId: 'claude-ab1' })).toBeNull();
    expect(
      await at(90, ranking).m.byHand(SEAT, {
        by: 'Dalton',
        hideAccounts: false,
        accountId: 'claude-ab1',
      })
    ).toMatchObject({ reason: { kind: 'by-hand', to: 'claude-ab1' } });
  });

  // DOR-4439. Red when: an agent naming a signed-out account is let through, or told "no account left".
  it('is refused, saying it is signed out, when it names a signed-out account', async () => {
    const ranking = [row('claude4'), row('claude-so', { signedOut: true, fiveHour: 0 })];
    const { m } = at(90, ranking);
    expect(await m.byHand(SEAT, { ...AGENT, accountId: 'claude-so' })).toEqual({
      refused: 'signed-out',
    });
    expect(await m.byHand(SEAT, AGENT)).toBeNull();
    // Signed out AND nearly out: the sign-in is not why, so it is not named.
    const both = at(90, [row('claude4'), row('claude-so', { signedOut: true, fiveHour: 99 })]);
    expect(await both.m.byHand(SEAT, { ...AGENT, accountId: 'claude-so' })).toBeNull();
    expect((await m.options(SEAT, { byAgent: true })).accounts).toEqual([
      expect.objectContaining({ id: 'claude-so', eligible: false, reason: SIGNED_OUT_REASON }),
    ]);
  });

  it('offers an agent only the accounts it may move to', async () => {
    const ranking = [
      row('claude4'),
      { ...row('claude', { fiveHour: 0 }), isDefault: true as const },
      row('claude-ab1', { noAutoMove: true }),
      row('claude3'),
    ];
    const { m } = at(90, ranking);
    expect((await m.options(SEAT, { byAgent: true })).accounts.map((a) => a.id)).toEqual([
      'claude3',
    ]);
    expect((await m.options(SEAT)).accounts.map((a) => a.id)).toEqual([
      'claude',
      'claude-ab1',
      'claude3',
    ]);
  });
});
