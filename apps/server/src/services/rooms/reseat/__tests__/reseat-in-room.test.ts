/**
 * Re-seat P0, driven through the real {@link RoomService} and dispatcher with
 * only the turn runner and the mover's ports scripted. QA's matrix:
 *
 * - a limit hit (before the turn or mid-turn) moves the seat and answers the
 *   same message again, once, with one room line;
 * - a turn that already posted is continued, never answered twice;
 * - an account at 95% moves the seat before the turn;
 * - a DM works the same way;
 * - every account limited: one out-of-usage line with the soonest reset, no loop;
 * - an expired seat starts fresh with its own line;
 * - a room with outsiders hears no account names (Security Must 7);
 * - the re-run keeps the original trigger's ceiling (Security Must 3);
 * - one Activity entry per move (Security Must 6).
 */
import { describe, expect, it } from 'vitest';
import { SIGNED_OUT_REASON } from '../../../core/usage/account-ranking.js';
import { open, SOON } from './reseat-in-room.fixtures.js';
import { viewerOf, postAs } from '../../__tests__/room-viewers.js';

describe('a seat whose account runs out', () => {
  it('moves to the account with room and answers the same message on the new seat', async () => {
    const w = open({
      accounts: [{ id: 'claude4', limitedUntil: SOON() }, { id: 'claude3' }],
      bound: true,
      turn: (request) => (request.sessionId === 'old-seat' ? 'fail' : 'answer'),
    });
    const asked = postAs(w.harness.service, w.room.id, {
      authorId: w.harness.human,
      text: '@ana what is next?',
    });
    await w.harness.service.triggersIdle();

    expect(w.runner.turns.map((t) => t.sessionId)).toEqual(['old-seat', 'moved-1']);
    const rerun = w.runner.turns[1]!;
    expect(rerun.prompt).toBe(asked.body.text);
    expect(rerun.accountHint).toBe('claude3');
    expect(rerun.seedContext).toContain('SUMMARY OF THE OLD SESSION');
    expect(w.harness.store.getRoomSession(w.room.id, w.ana)).toBe('moved-1');
    expect(w.notices()).toEqual([
      {
        text: "ana ran out of usage on Claude4, so it's continuing on Claude3.",
        notice: 'agent_reseated',
      },
    ]);
    expect(w.posts('done')).toHaveLength(1);
  });

  // The computer's new chat carries the old one's settings (`continueOnAccount`), emulated here.
  it('copies the old seat’s settings onto the new one before its first turn (Must 1)', async () => {
    const w = open({
      accounts: [{ id: 'claude4', limitedUntil: SOON() }, { id: 'claude3' }],
      bound: true,
      turn: (request) => (request.sessionId === 'old-seat' ? 'fail' : 'answer'),
    });
    postAs(w.harness.service, w.room.id, { authorId: w.harness.human, text: '@ana go' });
    await w.harness.service.triggersIdle();
    expect(w.settings.get('moved-1')).toEqual({ permissionMode: 'acceptEdits', model: 'opus' });
  });

  it('re-runs under the original trigger’s ceiling (Must 3)', async () => {
    const w = open({
      accounts: [{ id: 'claude4', limitedUntil: SOON() }, { id: 'claude3' }],
      bound: true,
      turn: (request) => (request.sessionId === 'old-seat' ? 'fail' : 'answer'),
    });
    postAs(w.harness.service, w.room.id, { authorId: w.harness.human, text: '@ana go' });
    await w.harness.service.triggersIdle();
    const [first, rerun] = w.runner.turns;
    expect(rerun!.permissionCeiling).toEqual(first!.permissionCeiling);
    expect(rerun!.externalAuthor).toBe(first!.externalAuthor);
  });

  it('records one Activity entry for the move (Must 6)', async () => {
    const w = open({
      accounts: [{ id: 'claude4', limitedUntil: SOON() }, { id: 'claude3' }],
      bound: true,
      turn: (request) => (request.sessionId === 'old-seat' ? 'fail' : 'answer'),
    });
    const asked = postAs(w.harness.service, w.room.id, {
      authorId: w.harness.human,
      text: '@ana go',
    });
    await w.harness.service.triggersIdle();
    expect(w.activity).toEqual([
      expect.objectContaining({
        trigger: 'account',
        roomId: w.room.id,
        authorId: w.ana,
        entryId: asked.id,
        fromSessionId: 'old-seat',
        toSessionId: 'moved-1',
        fromAccountId: 'claude4',
        toAccountId: 'claude3',
      }),
    ]);
  });

  it('continues a message the failed turn already posted to, and never answers it twice', async () => {
    const w = open({
      accounts: [{ id: 'claude4', limitedUntil: SOON() }, { id: 'claude3' }],
      bound: true,
      turn: (request) => (request.sessionId === 'old-seat' ? 'post-then-fail' : 'answer'),
    });
    postAs(w.harness.service, w.room.id, { authorId: w.harness.human, text: '@ana go' });
    await w.harness.service.triggersIdle();
    expect(w.runner.turns[1]!.seedContext).toContain('Do not answer it again');
  });

  it('moves a seat at most once per message: a second limit gets the out-of-usage line', async () => {
    const w = open({
      accounts: [
        { id: 'claude4', limitedUntil: SOON() },
        { id: 'claude3', limitedUntil: SOON() },
      ],
      bound: true,
      turn: () => 'fail',
    });
    postAs(w.harness.service, w.room.id, { authorId: w.harness.human, text: '@ana go' });
    await w.harness.service.triggersIdle();
    expect(w.runner.turns).toHaveLength(2);
    expect(w.activity).toHaveLength(1);
    expect(w.notices().map((n) => n.notice)).toEqual(['agent_reseated', 'turn_failed']);
  });

  it('with every account out, says so once with the soonest reset, and does not loop', async () => {
    const soonest = new Date(Date.now() + 30 * 60_000).toISOString();
    const w = open({
      accounts: [
        { id: 'claude4', limitedUntil: SOON() },
        { id: 'claude3', limitedUntil: soonest, knownOut: true },
      ],
      bound: true,
      turn: () => 'fail',
    });
    postAs(w.harness.service, w.room.id, { authorId: w.harness.human, text: '@ana go' });
    await w.harness.service.triggersIdle();
    expect(w.runner.turns).toHaveLength(1);
    expect(w.activity).toEqual([]);
    const lines = w.notices();
    expect(lines).toHaveLength(1);
    expect(lines[0]!.notice).toBe('turn_failed');
    expect(lines[0]!.text).toMatch(
      /^ana is out of usage until .+, and no other account has any left/
    );
  });

  it('works the same in a DM', async () => {
    const w = open({
      dm: true,
      accounts: [{ id: 'claude4', limitedUntil: SOON() }, { id: 'claude3' }],
      bound: true,
      turn: (request) => (request.sessionId === 'old-seat' ? 'fail' : 'answer'),
    });
    postAs(w.harness.service, w.room.id, { authorId: w.harness.human, text: 'what is next?' });
    await w.harness.service.triggersIdle();
    expect(w.runner.turns.map((t) => t.sessionId)).toEqual(['old-seat', 'moved-1']);
    expect(w.notices().map((n) => n.notice)).toEqual(['agent_reseated']);
  });

  it('names no account in a room with outsiders (Must 7)', async () => {
    const w = open({
      outsiders: true,
      accounts: [{ id: 'claude4', limitedUntil: SOON() }, { id: 'claude3' }],
      bound: true,
      turn: (request) => (request.sessionId === 'old-seat' ? 'fail' : 'answer'),
    });
    postAs(w.harness.service, w.room.id, { authorId: w.harness.human, text: '@ana go' });
    await w.harness.service.triggersIdle();
    expect(w.notices()).toEqual([
      { text: 'ana switched accounts to keep answering.', notice: 'agent_reseated' },
    ]);
  });
});

describe('before a turn', () => {
  // DOR-5190: an open chat moves only when its account cannot take the turn.
  it('moves a seat whose account is signed out and runs the turn on the new seat', async () => {
    const w = open({
      accounts: [{ id: 'claude4', signedOut: true }, { id: 'claude3' }],
      bound: true,
      turn: () => 'answer',
    });
    postAs(w.harness.service, w.room.id, { authorId: w.harness.human, text: '@ana go' });
    await w.harness.service.triggersIdle();
    expect(w.runner.turns.map((t) => t.sessionId)).toEqual(['moved-1']);
    expect(w.runner.turns[0]!.accountHint).toBe('claude3');
    expect(w.notices()).toEqual([
      {
        text: 'Claude4 is signed out, so ana is continuing on Claude3.',
        notice: 'agent_reseated',
      },
    ]);
  });

  it('moves a seat whose account is already out, before its turn', async () => {
    const w = open({
      accounts: [{ id: 'claude4', limitedUntil: SOON(), knownOut: true }, { id: 'claude3' }],
      bound: true,
      turn: () => 'answer',
    });
    postAs(w.harness.service, w.room.id, { authorId: w.harness.human, text: '@ana go' });
    await w.harness.service.triggersIdle();
    expect(w.runner.turns.map((t) => t.sessionId)).toEqual(['moved-1']);
    expect(w.notices()).toEqual([
      {
        text: "ana ran out of usage on Claude4, so it's continuing on Claude3.",
        notice: 'agent_reseated',
      },
    ]);
  });

  it('leaves a seat at 95% where it is: an open chat does not move until its account is out', async () => {
    const w = open({
      accounts: [{ id: 'claude4', fiveHour: 96 }, { id: 'claude3' }],
      bound: true,
      turn: () => 'answer',
    });
    postAs(w.harness.service, w.room.id, { authorId: w.harness.human, text: '@ana go' });
    await w.harness.service.triggersIdle();
    expect(w.runner.turns.map((t) => t.sessionId)).toEqual(['old-seat']);
    expect(w.notices()).toEqual([]);
  });

  it('starts an expired seat fresh in the same seat, with its own line and no account change', async () => {
    const w = open({
      accounts: [{ id: 'claude4' }, { id: 'claude3' }],
      stranded: true,
      turn: () => 'answer',
    });
    postAs(w.harness.service, w.room.id, { authorId: w.harness.human, text: '@ana go' });
    await w.harness.service.triggersIdle();
    expect(w.runner.turns.map((t) => t.sessionId)).toEqual(['moved-1']);
    expect(w.runner.turns[0]!.accountHint).toBeUndefined();
    expect(w.notices()).toEqual([
      {
        text: 'ana started a fresh chat here. Its earlier one had expired.',
        notice: 'agent_reseated',
      },
    ]);
    expect(w.activity).toEqual([expect.objectContaining({ trigger: 'stranded' })]);
  });

  it('does nothing for a seat whose account has room', async () => {
    const w = open({
      accounts: [{ id: 'claude4' }, { id: 'claude3' }],
      bound: true,
      turn: () => 'answer',
    });
    postAs(w.harness.service, w.room.id, { authorId: w.harness.human, text: '@ana go' });
    await w.harness.service.triggersIdle();
    expect(w.runner.turns.map((t) => t.sessionId)).toEqual(['old-seat']);
    expect(w.activity).toEqual([]);
  });
});

describe('by hand (rooms.reseat)', () => {
  it('lets a person move an agent, with one line naming who did it', async () => {
    const w = open({
      accounts: [{ id: 'claude4' }, { id: 'claude3' }],
      bound: true,
      turn: () => 'answer',
    });
    const moved = await w.harness.service.reseatAgent(w.room.id, w.ana, w.harness.viewer, {
      accountId: 'claude3',
    });
    expect(moved).toEqual({ sessionId: 'moved-1' });
    expect(w.harness.store.getRoomSession(w.room.id, w.ana)).toBe('moved-1');
    const lines = w.notices();
    expect(lines).toHaveLength(1);
    expect(lines[0]!.notice).toBe('agent_reseated');
    expect(lines[0]!.text).toMatch(/ moved ana to Claude3\.$/);
    expect(w.activity).toEqual([
      expect.objectContaining({ trigger: 'person', toAccountId: 'claude3' }),
    ]);

    // Its next turn starts on the new account.
    postAs(w.harness.service, w.room.id, { authorId: w.harness.human, text: '@ana go' });
    await w.harness.service.triggersIdle();
    expect(w.runner.turns.map((t) => [t.sessionId, t.accountHint])).toEqual([
      ['moved-1', 'claude3'],
    ]);
  });

  // DOR-3145: the owner's yes, with four limits. Through the real room service.
  it('refuses an agent another agent’s seat, and its own below 80% of its account', async () => {
    const w = open({
      accounts: [{ id: 'claude4', fiveHour: 79 }, { id: 'claude3' }],
      bound: true,
      turn: () => 'answer',
    });
    await expect(
      w.harness.service.reseatAgent(w.room.id, w.ana, viewerOf(w.harness.service, w.bo))
    ).rejects.toMatchObject({
      code: 'PEOPLE_ONLY',
    });
    await expect(
      w.harness.service.reseatAgent(w.room.id, w.ana, viewerOf(w.harness.service, w.ana), {
        markedTurn: false,
      })
    ).rejects.toMatchObject({ code: 'AGENT_MAY_NOT_MOVE_YET' });
    expect(w.activity).toEqual([]);
    expect(w.notices()).toEqual([]);
  });

  // Red when: the room line stops being written for an agent's own move. The owner's second limit.
  it('lets an agent move its own seat at 80%, with the room’s line and one Activity entry', async () => {
    const w = open({
      accounts: [{ id: 'claude4', fiveHour: 80 }, { id: 'claude3' }],
      bound: true,
      turn: () => 'answer',
    });
    const moved = await w.harness.service.reseatAgent(
      w.room.id,
      w.ana,
      viewerOf(w.harness.service, w.ana),
      {
        markedTurn: false,
      }
    );
    expect(moved).toEqual({ sessionId: 'moved-1' });
    expect(w.harness.store.getRoomSession(w.room.id, w.ana)).toBe('moved-1');
    const lines = w.notices();
    expect(lines).toHaveLength(1);
    expect(lines[0]!.notice).toBe('agent_reseated');
    expect(w.activity).toEqual([
      expect.objectContaining({ trigger: 'person', toAccountId: 'claude3' }),
    ]);
  });

  // Red when: an unknown mark is read as unmarked. Only the capability reads the calling turn;
  // an agent reaching the move any other way (the HTTP route) names none, and is refused.
  it('refuses an agent that does not say whether its turn is marked, as the HTTP route does not', async () => {
    const w = open({
      accounts: [{ id: 'claude4', fiveHour: 99 }, { id: 'claude3' }],
      bound: true,
      turn: () => 'answer',
    });
    await expect(
      w.harness.service.reseatAgent(w.room.id, w.ana, viewerOf(w.harness.service, w.ana))
    ).rejects.toMatchObject({
      code: 'PEOPLE_ONLY',
    });
    await expect(
      w.harness.service.reseatOptions(w.room.id, w.ana, viewerOf(w.harness.service, w.ana))
    ).rejects.toMatchObject({
      code: 'PEOPLE_ONLY',
    });
    expect(w.notices()).toEqual([]);
    // A person names no mark and is unchanged.
    expect((await w.harness.service.reseatOptions(w.room.id, w.ana, w.harness.viewer)).seated).toBe(
      true
    );
  });

  it('shows an agent only the accounts it may move to, and refuses its options from a marked turn', async () => {
    const w = open({
      accounts: [{ id: 'claude4', fiveHour: 90 }, { id: 'claude3' }],
      bound: true,
      turn: () => 'answer',
    });
    const mine = await w.harness.service.reseatOptions(
      w.room.id,
      w.ana,
      viewerOf(w.harness.service, w.ana),
      {
        markedTurn: false,
      }
    );
    expect(mine.accounts.map((a) => a.id)).toEqual(['claude3']);
    await expect(
      w.harness.service.reseatOptions(w.room.id, w.ana, viewerOf(w.harness.service, w.ana), {
        markedTurn: true,
      })
    ).rejects.toMatchObject({ code: 'PEOPLE_ONLY' });
  });

  it('refuses an agent its own seat from a marked turn, at any usage', async () => {
    const w = open({
      accounts: [{ id: 'claude4', fiveHour: 99 }, { id: 'claude3' }],
      bound: true,
      turn: () => 'answer',
    });
    await expect(
      w.harness.service.reseatAgent(w.room.id, w.ana, viewerOf(w.harness.service, w.ana), {
        markedTurn: true,
      })
    ).rejects.toMatchObject({ code: 'PEOPLE_ONLY' });
    expect(w.notices()).toEqual([]);
  });

  it('says so when no account can take the agent', async () => {
    const w = open({
      accounts: [{ id: 'claude4' }, { id: 'claude3', fiveHour: 99 }],
      bound: true,
      turn: () => 'answer',
    });
    await expect(
      w.harness.service.reseatAgent(w.room.id, w.ana, w.harness.viewer)
    ).rejects.toMatchObject({ code: 'NO_ACCOUNT_LEFT' });
  });

  it('lists where the agent could move, without the account it is on', async () => {
    const w = open({
      accounts: [{ id: 'claude4' }, { id: 'claude3' }, { id: 'claude2', fiveHour: 99 }],
      bound: true,
      turn: () => 'answer',
    });
    const options = await w.harness.service.reseatOptions(w.room.id, w.ana, w.harness.viewer);
    expect(options.seated).toBe(true);
    expect(options.current).toEqual({ id: 'claude4', label: 'Claude4' });
    expect(options.accounts.map((a) => [a.id, a.eligible, a.reason])).toEqual([
      ['claude3', true, ''],
      ['claude2', false, 'Almost out of usage'],
    ]);
  });

  // DOR-4439. Red when: the options drop `signedOut`, so the dialog shows no hint.
  it('tells a person which account is signed out, and still lets them pick it', async () => {
    const w = open({
      accounts: [{ id: 'claude4' }, { id: 'claude3', signedOut: true }],
      bound: true,
      turn: () => 'answer',
    });
    const options = await w.harness.service.reseatOptions(w.room.id, w.ana, w.harness.viewer);
    expect(options.accounts).toEqual([
      expect.objectContaining({
        id: 'claude3',
        eligible: true,
        signedOut: true,
        reason: SIGNED_OUT_REASON,
      }),
    ]);
  });

  // DOR-4439. Red when: the agent is told "no account left", or the 80% rule, for a sign-in.
  it('tells an agent naming a signed-out account that it is signed out', async () => {
    const w = open({
      accounts: [
        { id: 'claude4', fiveHour: 90 },
        { id: 'claude3', signedOut: true },
      ],
      bound: true,
      turn: () => 'answer',
    });
    await expect(
      w.harness.service.reseatAgent(w.room.id, w.ana, viewerOf(w.harness.service, w.ana), {
        markedTurn: false,
        accountId: 'claude3',
      })
    ).rejects.toMatchObject({
      code: 'AGENT_MAY_NOT_MOVE_YET',
      message: 'Signed out. Ask a person to sign that account in, or to move you there.',
    });
    expect(w.activity).toEqual([]);
  });

  it('says the agent has no seat yet when it has not answered in the room', async () => {
    const w = open({ accounts: [{ id: 'claude4' }, { id: 'claude3' }], turn: () => 'answer' });
    const options = await w.harness.service.reseatOptions(w.room.id, w.ana, w.harness.viewer);
    expect(options).toEqual({ current: null, accounts: [], seated: false });
  });
});

describe('the review’s edge cases', () => {
  it('a re-run that continues an answer and adds nothing is not called a decline', async () => {
    const w = open({
      accounts: [{ id: 'claude4', limitedUntil: SOON() }, { id: 'claude3' }],
      bound: true,
      turn: (request) => (request.sessionId === 'old-seat' ? 'post-then-fail' : 'quiet'),
    });
    postAs(w.harness.service, w.room.id, { authorId: w.harness.human, text: '@ana go' });
    await w.harness.service.triggersIdle();
    expect(w.runner.turns).toHaveLength(2);
    expect(w.notices().map((n) => n.notice)).toEqual(['agent_reseated']);
  });

  it('Stop pressed while the room decides what follows a limit: nothing answers, and nothing moves', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const w = open({
      accounts: [{ id: 'claude4', limitedUntil: SOON() }, { id: 'claude3' }],
      bound: true,
      summaryGate: gate,
      turn: (request) => (request.sessionId === 'old-seat' ? 'fail' : 'answer'),
    });
    postAs(w.harness.service, w.room.id, { authorId: w.harness.human, text: '@ana go' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await w.harness.service.haltAgent(w.room.id, w.ana, w.harness.viewer);
    release();
    await w.harness.service.triggersIdle();
    expect(w.runner.turns).toHaveLength(1);
    expect(w.posts('done')).toHaveLength(0);
    expect(w.notices().map((n) => n.notice)).not.toContain('agent_reseated');
    expect(w.harness.store.getRoomSession(w.room.id, w.ana)).toBe('old-seat');
  });

  it('a by-hand move while the room decides what follows a limit is refused as working', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const w = open({
      accounts: [{ id: 'claude4', limitedUntil: SOON() }, { id: 'claude3' }, { id: 'claude2' }],
      bound: true,
      summaryGate: gate,
      turn: (request) => (request.sessionId === 'old-seat' ? 'fail' : 'answer'),
    });
    postAs(w.harness.service, w.room.id, { authorId: w.harness.human, text: '@ana go' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await expect(
      w.harness.service.reseatAgent(w.room.id, w.ana, w.harness.viewer, { accountId: 'claude2' })
    ).rejects.toMatchObject({ code: 'AGENT_WORKING' });
    release();
    await w.harness.service.triggersIdle();
    expect(w.activity).toHaveLength(1);
  });

  it('a by-hand move for an agent that has not answered here yet says there is nothing to move', async () => {
    const w = open({ accounts: [{ id: 'claude4' }, { id: 'claude3' }], turn: () => 'answer' });
    await expect(
      w.harness.service.reseatAgent(w.room.id, w.ana, w.harness.viewer)
    ).rejects.toMatchObject({ code: 'NOTHING_TO_MOVE' });
    expect(w.notices()).toEqual([]);
  });

  it('a limit on a runtime that cannot move keeps today’s line, with no claim about other accounts', async () => {
    const w = open({
      runtime: 'opencode',
      accounts: [{ id: 'claude4', limitedUntil: SOON() }, { id: 'claude3' }],
      bound: true,
      turn: () => 'fail',
    });
    postAs(w.harness.service, w.room.id, { authorId: w.harness.human, text: '@ana go' });
    await w.harness.service.triggersIdle();
    const lines = w.notices();
    expect(lines).toHaveLength(1);
    expect(lines[0]!.text).not.toContain('no other account');
  });

  it('a moved seat that has not run yet is not taken for an expired one', async () => {
    const w = open({
      accounts: [{ id: 'claude4', limitedUntil: SOON() }, { id: 'claude3' }],
      bound: true,
      turn: (request, n) => (n === 1 ? 'fail' : 'answer'),
    });
    postAs(w.harness.service, w.room.id, { authorId: w.harness.human, text: '@ana go' });
    await w.harness.service.triggersIdle();
    expect(w.activity.map((a) => a.trigger)).toEqual(['account']);
  });
});
