/**
 * Which account a room seat moves to (Security Must 4): only accounts core's
 * own ranking offers for the folder's project (person-set eligibility, never
 * the agent's folder or the advisor), on the same runtime, never DorkOS
 * credits, never one that is out or nearly out. None left: the earliest time
 * any of them is usable again, so the room can say when.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CREDITS_ACCOUNT_ID, type AccountUsage } from '@dorkos/shared/account-usage';
import type { RankedAccount } from '../../../core/usage/account-ranking.js';
import {
  accountFactOf,
  accountRoomOf,
  canTakeWork,
  isMainAccount,
  moveTargetFacts,
  nearlyOut,
  pickReseatAccount,
} from '../reseat-accounts.js';

type Window = AccountUsage['windows'][number];

function window(key: string, usedPct: number | null, resetsAt: string | null = null): Window {
  return {
    key,
    label: key,
    usedPct,
    resetsAt,
    status: null,
    expired: false,
    observedAt: '2026-10-20T00:00:00.000Z',
    source: 'sdk_usage',
  } as Window;
}

function row(
  id: string,
  opts: {
    weekly?: number | null;
    fiveHour?: number | null;
    limited?: string | null;
    weeklyResets?: string;
    fiveHourResets?: string;
    runtime?: string;
    notAllowed?: true;
    noAutoMove?: true;
  } = {}
): RankedAccount {
  const limited = opts.limited !== undefined;
  return {
    runtime: opts.runtime ?? 'claude-code',
    id,
    label: id,
    color: '#000000',
    eligible: !limited,
    reason: '',
    ...(opts.notAllowed ? { notAllowed: true as const } : {}),
    ...(opts.noAutoMove ? { noAutoMove: true as const } : {}),
    usage: {
      runtime: 'claude-code',
      accountId: id,
      path: `/accounts/${id}`,
      label: id,
      color: '#000000',
      subscriptionType: null,
      plan: null,
      credits: null,
      spend: null,
      windows: [
        window('seven_day', opts.weekly ?? 10, opts.weeklyResets ?? null),
        window('five_hour', opts.fiveHour ?? 10, opts.fiveHourResets ?? null),
      ],
      state: limited ? 'limited' : 'ok',
      limit: limited ? { window: 'five_hour', resetsAt: opts.limited ?? null } : null,
      updatedAt: null,
    } as AccountUsage,
  };
}

describe('nearlyOut', () => {
  it('reads 95% of the 5-hour or the weekly window as nearly out', () => {
    expect(nearlyOut(row('a', { fiveHour: 95 }).usage)).toBe(true);
    expect(nearlyOut(row('a', { weekly: 97 }).usage)).toBe(true);
    expect(nearlyOut(row('a', { weekly: 94.9, fiveHour: 80 }).usage)).toBe(false);
  });

  it('reads a limited account as out, and unknown usage as not nearly out', () => {
    expect(nearlyOut(row('a', { limited: null }).usage)).toBe(true);
    expect(nearlyOut(row('a', { weekly: null, fiveHour: null }).usage)).toBe(false);
  });
});

/** An automatic pick, with the main sign-in kept for the person. */
const AGENT = { mainForAgents: false };

describe('pickReseatAccount', () => {
  it('takes the first account in core’s order that is not the seat’s own', () => {
    const pick = pickReseatAccount(
      [row('claude4'), row('claude3'), row('claude2')],
      {
        runtime: 'claude-code',
        currentAccountId: 'claude4',
      },
      AGENT
    );
    expect(pick).toMatchObject({ kind: 'move', account: { id: 'claude3' } });
  });

  it('never picks DorkOS credits, even first in the list', () => {
    const pick = pickReseatAccount(
      [row(CREDITS_ACCOUNT_ID), row('claude3')],
      {
        runtime: 'claude-code',
        currentAccountId: 'claude4',
      },
      AGENT
    );
    expect(pick).toMatchObject({ kind: 'move', account: { id: 'claude3' } });
  });

  it('never picks an account the project does not allow, a limited one or a nearly-out one', () => {
    const pick = pickReseatAccount(
      [
        row('claude-ab1', { notAllowed: true }),
        row('claude2', { limited: '2026-10-20T16:10:00.000Z' }),
        row('claude3', { fiveHour: 96 }),
        row('claude5'),
      ],
      { runtime: 'claude-code', currentAccountId: 'claude4' },
      AGENT
    );
    expect(pick).toMatchObject({ kind: 'move', account: { id: 'claude5' } });
  });

  it('never picks an account kept out of automatic moves, even first and with the most room', () => {
    const pick = pickReseatAccount(
      [
        row('claude-ab1', { noAutoMove: true, weekly: 0, fiveHour: 0 }),
        row('claude3', { weekly: 80, fiveHour: 70 }),
      ],
      { runtime: 'claude-code', currentAccountId: 'claude4' },
      AGENT
    );
    expect(pick).toMatchObject({ kind: 'move', account: { id: 'claude3' } });
  });

  it('moves nowhere rather than onto a kept-out account, and names no reset time for it', () => {
    const pick = pickReseatAccount(
      [
        row('claude-ab1', { noAutoMove: true, limited: '2026-10-20T15:00:00.000Z' }),
        row('claude-ab2', { noAutoMove: true }),
        row('claude4', { limited: '2026-10-20T18:00:00.000Z' }),
      ],
      { runtime: 'claude-code', currentAccountId: 'claude4' },
      AGENT
    );
    expect(pick).toEqual({ kind: 'none', earliestResetAt: '2026-10-20T18:00:00.000Z' });
  });

  it('takes a kept-out account only when a person named it', () => {
    const named = [row('claude-ab1', { noAutoMove: true })];
    const seat = { runtime: 'claude-code', currentAccountId: 'claude4' };
    expect(pickReseatAccount(named, seat, AGENT).kind).toBe('none');
    expect(pickReseatAccount(named, seat, { keptOut: true, mainForAgents: true })).toMatchObject({
      kind: 'move',
      account: { id: 'claude-ab1' },
    });
  });

  // Security (t2d on #4988, S2): no caller reaches the main sign-in by leaving the setting
  // out. The type is the guard: this row fails to compile once either is optional again.
  it('needs the main sign-in setting named on every pick', () => {
    const unnamed = (): void => {
      // @ts-expect-error `mainForAgents` is required.
      pickReseatAccount([row('claude3')], { runtime: 'claude-code', currentAccountId: null }, {});
      // @ts-expect-error `mainForAgents` is required.
      canTakeWork(row('claude3'));
    };
    expect(unnamed).toBeTypeOf('function');
  });

  it('never moves to another runtime', () => {
    const pick = pickReseatAccount(
      [row('default', { runtime: 'codex' })],
      {
        runtime: 'claude-code',
        currentAccountId: 'claude4',
      },
      AGENT
    );
    expect(pick.kind).toBe('none');
  });

  it('with nothing left, answers the earliest time any eligible account is usable again', () => {
    const pick = pickReseatAccount(
      [
        row('claude4', { limited: '2026-10-20T18:00:00.000Z' }),
        row('claude3', { limited: '2026-10-20T16:10:00.000Z' }),
        row('claude2', { weekly: 99, weeklyResets: '2026-10-21T09:00:00.000Z' }),
        row(CREDITS_ACCOUNT_ID),
      ],
      { runtime: 'claude-code', currentAccountId: 'claude4' },
      AGENT
    );
    expect(pick).toEqual({ kind: 'none', earliestResetAt: '2026-10-20T16:10:00.000Z' });
  });

  it('with nothing left and no reset known, says so with null', () => {
    const pick = pickReseatAccount(
      [row('claude4', { limited: null })],
      {
        runtime: 'claude-code',
        currentAccountId: 'claude4',
      },
      AGENT
    );
    expect(pick).toEqual({ kind: 'none', earliestResetAt: null });
  });
});

describe('the turn account rule’s facts (DOR-5190)', () => {
  it('reads each account’s room', () => {
    expect(accountRoomOf(row('a'))).toBe('ok');
    expect(accountRoomOf(row('a', { fiveHour: 96 }))).toBe('nearly-out');
    expect(accountRoomOf(row('a', { limited: null }))).toBe('out');
    expect(accountRoomOf({ ...row('a'), signedOut: true })).toBe('signed-out');
  });

  it('says when an out account is out on one model’s window only', () => {
    const opus = row('a', { limited: null });
    opus.usage.windows.push(window('seven_day_opus', 100));
    opus.usage.limit = { window: 'seven_day_opus', resetsAt: null };
    expect(accountFactOf(opus, 0)).toMatchObject({ room: 'out', outOnOneModel: true });
    expect(accountFactOf(row('a', { limited: null }), 0)).not.toHaveProperty('outOnOneModel');
  });

  it.each<[string, { fiveHour?: number; spend?: true }]>([
    ['its 5-hour window is full too', { fiveHour: 100 }],
    ['its spend cap is reached', { spend: true }],
  ])('reads an account out on Opus as out on every model when %s', (_, opts) => {
    const opus = row('a', { limited: null, fiveHour: opts.fiveHour ?? 10 });
    opus.usage.windows.push(window('seven_day_opus', 100));
    opus.usage.limit = { window: 'seven_day_opus', resetsAt: null };
    if (opts.spend) opus.usage.spend = { costUsd: 50, limitUsd: 50 } as never;
    expect(accountFactOf(opus, 0)).not.toHaveProperty('outOnOneModel');
  });

  // DOR-3591 M1: Main and credits are judged by folder, whatever the row's id.
  it('keeps a row on Main’s folder or the credits folder off every automatic pick', () => {
    const twin = { ...row('twin'), mainSignIn: true as const };
    const paid = { ...row('paid'), creditsFolder: true as const };
    expect(isMainAccount(twin)).toBe(true);
    const facts = moveTargetFacts(
      [row('meadow'), twin, paid, row('quarry')],
      'claude-code',
      'meadow',
      () => 0
    );
    expect(facts.map((f) => [f.id, f.main])).toEqual([
      ['twin', true],
      ['quarry', false],
    ]);
    expect(
      pickReseatAccount(
        [row('meadow'), twin, paid],
        { runtime: 'claude-code', currentAccountId: 'meadow' },
        { mainForAgents: false }
      )
    ).toMatchObject({ kind: 'none' });
  });

  // DOR-3248: an automatic move never lands on anything that bills.
  it('never offers an account billed per turn as a move target', () => {
    const metered = row('keyed');
    metered.usage = { ...metered.usage, spend: { costUsd: 1 } } as unknown as AccountUsage;
    expect(
      moveTargetFacts(
        [row('meadow'), metered, row('quarry')],
        'claude-code',
        'meadow',
        () => 0
      ).map((f) => f.id)
    ).toEqual(['quarry']);
  });

  // DOR-3248: an account folder whose own settings name a key bills per token.
  it('never offers or picks a folder whose settings bill per token on its own', () => {
    const dir = mkdtempSync(join(tmpdir(), 'keyed-'));
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ env: { ANTHROPIC_API_KEY: 'edge-test-only' } })
    );
    const keyed = row('keyed');
    keyed.usage = { ...keyed.usage, path: dir };
    const ranking = [row('meadow'), keyed, row('quarry')];
    expect(moveTargetFacts(ranking, 'claude-code', 'meadow', () => 0).map((f) => f.id)).toEqual([
      'quarry',
    ]);
    expect(
      pickReseatAccount(
        [row('meadow'), keyed],
        {
          runtime: 'claude-code',
          currentAccountId: 'meadow',
        },
        AGENT
      )
    ).toMatchObject({ kind: 'none' });
    // A person naming it still may: the guard is on automatic moves.
    expect(
      pickReseatAccount(
        [keyed],
        { runtime: 'claude-code', currentAccountId: 'meadow' },
        { keptOut: true, mainForAgents: true }
      )
    ).toMatchObject({ kind: 'move', account: { id: 'keyed' } });
  });

  it('offers the accounts a run could move to, keeping out ones for their reset time', () => {
    const facts = moveTargetFacts(
      [
        row('meadow'),
        row(CREDITS_ACCOUNT_ID),
        row('kept', { noAutoMove: true }),
        row('barred', { notAllowed: true }),
        { ...row('gone'), signedOut: true },
        row('orchard', { limited: '2026-10-20T16:10:00.000Z' }),
        row('quarry'),
      ],
      'claude-code',
      'meadow',
      (id) => (id === 'quarry' ? 2 : 0)
    );
    expect(facts.map((fact) => [fact.id, fact.room, fact.liveRuns])).toEqual([
      ['orchard', 'out', 0],
      ['quarry', 'ok', 2],
    ]);
    expect(facts[0]!.usableAgainAt).toBe('2026-10-20T16:10:00.000Z');
  });
});
