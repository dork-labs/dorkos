/**
 * The seat mover on its own: what one move writes and carries (Security Musts
 * 1, 2 and 4), and the rules that keep it to once per message and one launch.
 */
import { describe, expect, it, vi } from 'vitest';
import { CREDITS_ACCOUNT_ID } from '@dorkos/shared/account-usage';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { SIGNED_OUT_REASON } from '../../../core/usage/account-ranking.js';
import { marksOf, recordTurnLevels } from '../../../core/turn-power/turn-levels.js';
import { AGENT_MAY_RESEAT_OWN_SEAT, mayReseatByHand } from '../seat-mover.js';
import { mover, OPTS, row, SEAT } from './seat-mover.fixture.js';

/** A person's move to an account with room: the mover's own move, for the rows about what a move carries. */
const BY_HAND = { accountId: 'claude3', by: 'Dalton', hideAccounts: false };

describe('RoomSeatMover', () => {
  it('remembers the seat the old session held, so reports follow it (DOR-3720)', async () => {
    const recordSeatMove = vi.fn();
    const { m } = mover({ recordSeatMove });

    await m.byHand(SEAT, BY_HAND);

    expect(recordSeatMove).toHaveBeenCalledWith('old-seat', 'room-1', 'ana');
  });

  it('still moves the seat when that cannot be written', async () => {
    const { m, bound } = mover({
      recordSeatMove: () => {
        throw new Error('disk full');
      },
    });

    await m.byHand(SEAT, BY_HAND);

    expect(bound.get('room-1/ana')).toBe('new-seat');
  });

  it('remembers nothing when the store refuses the move', async () => {
    const recordSeatMove = vi.fn();
    const { m } = mover({ recordSeatMove, rebind: () => false });

    await m.byHand(SEAT, BY_HAND).catch(() => undefined);

    expect(recordSeatMove).not.toHaveBeenCalled();
  });

  it('carries a marked seat’s marks, before its first turn (Must 2)', async () => {
    const runtime = recordTurnLevels(
      {
        type: 'claude-code',
        getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
        async *sendMessage(): AsyncGenerator<StreamEvent> {
          yield { type: 'done', data: {} } as StreamEvent;
        },
      } as unknown as AgentRuntime,
      () => 'bypassPermissions'
    );
    for await (const _ of runtime.sendMessage('old-seat', 'hi', {
      permissionCeiling: { asks: 'always', reach: 'edit', outsider: true },
    })) {
      // drain
    }
    const { m } = mover();

    await m.byHand(SEAT, BY_HAND);

    expect(marksOf('new-seat', undefined)).toEqual({ outsider: true });
  });

  it('saves the old chat’s records only for a move that carries its summary', async () => {
    const rebind = vi.fn(() => true);
    await mover({ rebind }).m.byHand(SEAT, BY_HAND);
    await mover({ rebind, summaryOf: async () => '' }).m.byHand(SEAT, BY_HAND);
    const expired = mover({ rebind, transcriptState: async () => 'missing' });
    await expired.m.beforeTurn(SEAT, 'entry-1', { hideAccounts: false });

    const moved = ['room-1', 'ana', 'new-seat'];
    expect(rebind.mock.calls).toEqual([
      [...moved, expect.any(Function)],
      [...moved, undefined],
      [...moved, undefined],
    ]);
  });

  it('moves a seat that stored no mode at the level it ran at: an agent at Full stays Full (Must 1)', async () => {
    const asked: Array<[string, string]> = [];
    const { m, settings } = mover({
      effectiveModeOf: async (seat, runtime) => {
        asked.push([seat.agentPath, runtime]);
        return 'bypassPermissions';
      },
    });
    await m.byHand(SEAT, BY_HAND);
    expect(asked).toEqual([['/agents/ana', 'claude-code']]);
    expect(settings.get('new-seat')).toEqual({ permissionMode: 'bypassPermissions' });
  });

  it('keeps a person-set level below Full, never asking the agent’s level (Must 1)', async () => {
    let asked = false;
    const { m, settings } = mover({
      settingsOf: async (id) => (id === 'old-seat' ? { permissionMode: 'acceptEdits' } : null),
      effectiveModeOf: async () => {
        asked = true;
        return 'bypassPermissions';
      },
    });
    await m.byHand(SEAT, BY_HAND);
    expect(settings.get('new-seat')).toEqual({ permissionMode: 'acceptEdits' });
    expect(asked).toBe(false);
  });

  it('pins the runtime default only when the seat’s level is unknown (Must 1)', async () => {
    const { m, settings } = mover();
    await m.byHand(SEAT, BY_HAND);
    expect(settings.get('new-seat')).toEqual({
      permissionMode: CLAUDE_CODE_CAPABILITIES.permissionModes!.default,
    });
  });

  // DOR-5190: after a limit the mover moves nothing; the re-run's turn is carried on at admission.
  it('answers a message again once after a limit, leaving the seat where it is for admission', async () => {
    const { m, bound } = mover();
    expect((await m.afterLimit(SEAT, 'entry-1', OPTS)).kind).toBe('carry-on');
    expect((await m.afterLimit(SEAT, 'entry-1', OPTS)).kind).toBe('already-moved');
    expect(bound.size).toBe(0);
    // The re-run, on the same seat, is told how the failed turn stopped; no account is named.
    const launch = m.pendingLaunch('room-1', 'ana', 'old-seat');
    expect(launch?.seedContext).toContain('its account ran out of usage');
    expect(launch?.accountHint).toBeUndefined();
    // Read, not spent: a turn refused before launch leaves it for the next.
    expect(m.pendingLaunch('room-1', 'ana', 'old-seat')).toBeDefined();
    m.settleLaunch('room-1', 'ana', 'old-seat');
    expect(m.pendingLaunch('room-1', 'ana', 'old-seat')).toBeUndefined();
  });

  it('tells a re-run that its failed turn already posted to finish, not answer again', async () => {
    const { m } = mover();
    await m.afterLimit(SEAT, 'entry-1', { alreadyPosted: true });
    expect(m.pendingLaunch('room-1', 'ana', 'old-seat')?.seedContext).toContain(
      'Do not answer it again'
    );
    expect(m.pendingLaunch('room-1', 'ana', 'some-other-session')).toBeUndefined();
  });

  it('does not move a seat whose agent now runs on another program (Must 1)', async () => {
    const { m, settings } = mover({ newSeatRuntime: async () => 'codex' });
    expect((await m.afterLimit(SEAT, 'entry-1', OPTS)).kind).toBe('cannot-move');
    expect(settings.size).toBe(0);
    // And it did not use the message's one move.
    expect(m.mayMoveFor(SEAT, 'entry-1')).toBe(true);
  });

  it('does not move a seat when nobody can say which account it is on', async () => {
    const { m } = mover({ accountOf: async () => ({ id: null, label: null, usage: null }) });
    expect((await m.afterLimit(SEAT, 'entry-1', OPTS)).kind).toBe('cannot-move');
  });

  it('does not move a seat on a runtime whose accounts never run out', async () => {
    const { m } = mover({ runtimeOf: async () => 'opencode' });
    expect((await m.afterLimit(SEAT, 'entry-1', OPTS)).kind).toBe('cannot-move');
  });

  it('names no account in the summary when the room has outsiders (Must 7)', async () => {
    const asked: Array<{ accountLabel: string; accountPath: string | null }> = [];
    const { m } = mover({
      summaryOf: async (input) => {
        asked.push(input);
        return 'SUMMARY';
      },
    });
    await m.byHand(SEAT, { ...BY_HAND, hideAccounts: true });
    expect(asked).toEqual([
      expect.objectContaining({ accountLabel: 'its previous account', accountPath: null }),
    ]);
  });

  it('counts a move admission made against the message, with its Activity entry and the seat it held', async () => {
    const recordSeatMove = vi.fn();
    const { m, activity } = mover({ recordSeatMove });
    m.noteContinued(SEAT, 'entry-1', {
      fromChat: 'old-seat',
      toChat: 'new-chat',
      from: { id: 'claude4', label: 'Claude4' },
      to: { id: 'claude3', label: 'Claude3' },
    });
    expect((await m.afterLimit({ ...SEAT, sessionId: 'new-chat' }, 'entry-1', OPTS)).kind).toBe(
      'already-moved'
    );
    expect(recordSeatMove).toHaveBeenCalledWith('old-seat', 'room-1', 'ana');
    expect(activity).toEqual([
      expect.objectContaining({
        trigger: 'account',
        fromSessionId: 'old-seat',
        toSessionId: 'new-chat',
        toAccountId: 'claude3',
      }),
    ]);
  });

  // DOR-5190: the turn account rule decides; an open chat moves only when it must.
  it('keeps a seat whose account is only nearly out where it is, before a turn', async () => {
    const ranking = [row('claude4', { fiveHour: 97 }), row('claude3')];
    const { m } = mover({
      ranking: async () => ranking,
      accountOf: async () => ({ id: 'claude4', label: 'claude4', usage: ranking[0]!.usage }),
    });
    expect(await m.beforeTurn(SEAT, 'entry-1', { hideAccounts: false })).toBeNull();
    expect(m.mayMoveFor(SEAT, 'entry-1')).toBe(true);
  });

  it('leaves a seat whose account is out or signed out to admission before a turn', async () => {
    const ranking = [row('claude4', { signedOut: true }), row('claude3')];
    const { m, activity, bound } = mover({
      ranking: async () => ranking,
      accountOf: async () => ({ id: 'claude4', label: 'claude4', usage: ranking[0]!.usage }),
    });
    expect(await m.beforeTurn(SEAT, 'entry-1', { hideAccounts: false })).toBeNull();
    expect(activity).toEqual([]);
    expect(bound.size).toBe(0);
  });

  it('moves nowhere on its own without the rule, and says when the soonest account is back', async () => {
    const { m } = mover({ accountOutlook: async () => ({ kind: 'stay' }) });
    expect((await m.afterLimit(SEAT, 'entry-1', OPTS)).kind).toBe('cannot-move');
    const none = mover({
      accountOutlook: async () => ({
        kind: 'none',
        until: '2026-10-20T18:00:00.000Z',
        onlyMainHadRoom: true,
      }),
    });
    expect(await none.m.afterLimit(SEAT, 'entry-1', OPTS)).toEqual({
      kind: 'none',
      earliestResetAt: '2026-10-20T18:00:00.000Z',
    });
  });

  it('never moves a seat ahead of its first turn: the room’s new-session rules apply', async () => {
    const { m } = mover({ transcriptState: async () => 'unknown' });
    expect(await m.beforeTurn(SEAT, 'entry-1', { hideAccounts: false })).toBeNull();
  });

  it('by hand: refuses DorkOS credits and an account that cannot take work', async () => {
    const credits = row(CREDITS_ACCOUNT_ID);
    const { m } = mover({
      ranking: async () => [row('claude4'), credits, row('claude2', { fiveHour: 99 })],
    });
    expect(
      await m.byHand(SEAT, { accountId: CREDITS_ACCOUNT_ID, by: 'Dalton', hideAccounts: false })
    ).toBeNull();
    expect(
      await m.byHand(SEAT, { accountId: 'claude2', by: 'Dalton', hideAccounts: false })
    ).toBeNull();
    expect(
      await m.byHand({ ...SEAT, sessionId: null }, { by: 'Dalton', hideAccounts: false })
    ).toBe('nothing-to-move');
  });

  it('by hand: moves to the named account and says who did it', async () => {
    const { m, activity } = mover();
    const move = await m.byHand(SEAT, { accountId: 'claude3', by: 'Dalton', hideAccounts: false });
    expect(move).toMatchObject({ reason: { kind: 'by-hand', by: 'Dalton', to: 'claude3' } });
    expect(activity).toEqual([expect.objectContaining({ trigger: 'person', by: 'Dalton' })]);
  });

  it('never carries a seat on to a kept-out account on its own after a limit', async () => {
    const ranking = [
      row('claude4', { limited: true }),
      row('claude-ab1', { noAutoMove: true, fiveHour: 0 }),
      row('claude3', { fiveHour: 60 }),
    ];
    const { m } = mover({
      ranking: async () => ranking,
      accountOf: async () => ({ id: 'claude4', label: 'claude4', usage: ranking[0]!.usage }),
    });
    expect((await m.afterLimit(SEAT, 'entry-1', OPTS)).kind).toBe('carry-on');

    const only = mover({
      ranking: async () => [
        row('claude4', { limited: true }),
        row('claude-ab1', { noAutoMove: true }),
      ],
    });
    expect((await only.m.afterLimit(SEAT, 'entry-2', OPTS)).kind).toBe('none');
  });

  it('by hand: moves to a kept-out account a person names, but never picks it as the best', async () => {
    const ranking = [
      row('claude4', { limited: true }),
      row('claude-ab1', { noAutoMove: true }),
      row('claude3'),
    ];
    const named = mover({ ranking: async () => ranking });
    const move = await named.m.byHand(SEAT, {
      accountId: 'claude-ab1',
      by: 'Dalton',
      hideAccounts: false,
    });
    expect(move).toMatchObject({ reason: { kind: 'by-hand', to: 'claude-ab1' } });

    const best = mover({ ranking: async () => ranking });
    await best.m.byHand(SEAT, { by: 'Dalton', hideAccounts: false });
    expect(best.m.pendingLaunch('room-1', 'ana', 'new-seat')).toMatchObject({
      accountHint: 'claude3',
    });

    // And the picker still lists it, so a person can choose it.
    const { accounts } = await best.m.options(SEAT);
    expect(accounts.map((a) => a.id)).toContain('claude-ab1');
  });

  // DOR-4439. Red when: an automatic move reads `eligible` alone.
  it('never moves a seat onto a signed-out account on its own, nor picks it as the best', async () => {
    const ranking = [
      row('claude4', { limited: true }),
      row('claude-so', { signedOut: true, fiveHour: 0 }),
      row('claude3', { fiveHour: 60 }),
    ];
    const { m } = mover({
      ranking: async () => ranking,
      accountOf: async () => ({ id: 'claude4', label: 'claude4', usage: ranking[0]!.usage }),
    });
    expect((await m.afterLimit(SEAT, 'entry-1', OPTS)).kind).toBe('carry-on');

    const only = mover({
      ranking: async () => [
        row('claude4', { limited: true }),
        row('claude-so', { signedOut: true }),
      ],
    });
    expect((await only.m.afterLimit(SEAT, 'entry-2', OPTS)).kind).toBe('none');

    const best = mover({ ranking: async () => ranking });
    await best.m.byHand(SEAT, { by: 'Dalton', hideAccounts: false });
    expect(best.m.pendingLaunch('room-1', 'ana', 'new-seat')).toMatchObject({
      accountHint: 'claude3',
    });
  });

  // DOR-4439. Red when: a signed-out account is made not eligible, refusing a person.
  it('by hand: a person moves a seat onto a signed-out account they name, told it is signed out', async () => {
    const ranking = [row('claude4', { limited: true }), row('claude-so', { signedOut: true })];
    const { m, activity } = mover({ ranking: async () => ranking });
    const { accounts } = await m.options(SEAT);
    expect(accounts).toEqual([
      expect.objectContaining({
        id: 'claude-so',
        eligible: true,
        signedOut: true,
        reason: SIGNED_OUT_REASON,
      }),
    ]);
    const move = await m.byHand(SEAT, {
      accountId: 'claude-so',
      by: 'Dalton',
      hideAccounts: false,
    });
    expect(move).toMatchObject({ reason: { kind: 'by-hand', by: 'Dalton', to: 'claude-so' } });
    expect(m.pendingLaunch('room-1', 'ana', 'new-seat')).toMatchObject({
      accountHint: 'claude-so',
    });
    expect(activity).toEqual([expect.objectContaining({ trigger: 'person', by: 'Dalton' })]);
  });

  it('offers every allowed account but the seat’s own, marking which can take work', async () => {
    const { m } = mover({
      ranking: async () => [
        row('claude4'),
        row(CREDITS_ACCOUNT_ID),
        row('claude3'),
        row('claude2', { limited: true }),
      ],
    });
    const { accounts } = await m.options(SEAT);
    expect(accounts.map((a) => [a.id, a.eligible])).toEqual([
      ['claude3', true],
      ['claude2', false],
    ]);
  });
});

describe('mayReseatByHand (Must 5)', () => {
  const person = { callerIsPerson: true, callerId: 'kai', seatAuthorId: 'ana', markedTurn: false };
  const agentOwn = {
    callerIsPerson: false,
    callerId: 'ana',
    seatAuthorId: 'ana',
    markedTurn: false,
  };

  it('ships with agents switched on, after the owner’s yes (DOR-3145)', () => {
    expect(AGENT_MAY_RESEAT_OWN_SEAT).toBe(true);
  });

  // Red when: the own-seat or the marked-turn half of `mayReseatByHand` is removed. The owner's
  // fourth limit: no move from a turn that read outside words.
  it('as shipped: a person moves any seat; an agent only its own, never from a marked turn', () => {
    expect(mayReseatByHand(person)).toBe(true);
    expect(mayReseatByHand({ ...person, markedTurn: true })).toBe(true);
    expect(mayReseatByHand(agentOwn)).toBe(true);
    expect(mayReseatByHand({ ...agentOwn, seatAuthorId: 'bo' })).toBe(false);
    expect(mayReseatByHand({ ...agentOwn, markedTurn: true })).toBe(false);
  });

  it('with agents switched off: no agent moves any seat', () => {
    expect(mayReseatByHand(agentOwn, false)).toBe(false);
    expect(mayReseatByHand(person, false)).toBe(true);
  });

  it('with agents switched on: only an agent’s own seat, and never from a marked turn', () => {
    expect(mayReseatByHand(agentOwn, true)).toBe(true);
    expect(mayReseatByHand({ ...agentOwn, seatAuthorId: 'bo' }, true)).toBe(false);
    expect(mayReseatByHand({ ...agentOwn, markedTurn: true }, true)).toBe(false);
  });
});

describe('failed-seat recovery policy', () => {
  it('does not invoke ranking or replace an unknown/protected failure', async () => {
    const ranking = vi.fn();
    const { m, bound } = mover({ ranking, recoveryCandidate: async () => null });
    expect(await m.recoverFailedSeat(SEAT, 'new-work', () => true)).toBeNull();
    expect(ranking).not.toHaveBeenCalled();
    expect(bound.size).toBe(0);
  });
  it('will not recover after current admission is revoked', async () => {
    const candidate = vi.fn();
    const { m, bound } = mover({ recoveryCandidate: candidate });
    expect(await m.recoverFailedSeat(SEAT, 'new-work', () => false)).toBeNull();
    expect(candidate).not.toHaveBeenCalled();
    expect(bound.size).toBe(0);
  });
});
