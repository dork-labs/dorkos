/**
 * The re-seat suite's room: the real {@link RoomService} and dispatcher, with
 * only the turn runner and the mover's ports scripted (`reseat-in-room.test.ts`).
 *
 * @module services/rooms/reseat/__tests__/reseat-in-room.fixtures
 */
import type { AccountUsage } from '@dorkos/shared/account-usage';
import type { SessionSettings } from '@dorkos/shared/schemas';
import type { RoomTurnRequest } from '../../room-turn-port.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { SIGNED_OUT_REASON, type RankedAccount } from '../../../core/usage/account-ranking.js';
import {
  agentLookupFor,
  createRoomHarness,
  outcomeRunner,
  type ScriptedTurnRunner,
} from '../../__tests__/room-test-harness.js';
import { RoomSeatMover, type ReseatActivity, type SeatMoverDeps } from '../seat-mover.js';
import { ruleOutlook } from './seat-mover.fixture.js';
import { reseatSettings } from '../../../session/fleet/carry-over-power.js';

const AGENTS = agentLookupFor({
  '/agents/ana': { name: 'ana' },
  '/agents/bo': { name: 'bo' },
});
export const SOON = () => new Date(Date.now() + 60 * 60_000).toISOString();

interface Account {
  id: string;
  fiveHour?: number;
  /** The account runs out when a turn runs on it, resetting at this time. */
  limitedUntil?: string | null;
  /** The usage store already knows it is out, before any turn. */
  knownOut?: boolean;
  /** A turn or a login last saw it signed out, as core's ranking marks it (DOR-4439). */
  signedOut?: true;
}

function ranked(account: Account, hit = false): RankedAccount {
  const limited = account.limitedUntil !== undefined && (hit || account.knownOut === true);
  return {
    runtime: 'claude-code',
    id: account.id,
    label: account.id[0]!.toUpperCase() + account.id.slice(1),
    color: '#000000',
    eligible: !limited,
    reason: account.signedOut ? SIGNED_OUT_REASON : '',
    ...(account.signedOut ? { signedOut: true as const } : {}),
    usage: {
      runtime: 'claude-code',
      accountId: account.id,
      path: `/accounts/${account.id}`,
      label: account.id[0]!.toUpperCase() + account.id.slice(1),
      color: '#000000',
      subscriptionType: null,
      plan: null,
      credits: null,
      spend: null,
      windows: [
        {
          key: 'five_hour',
          label: '5-hour window',
          usedPct: account.fiveHour ?? 10,
          resetsAt: null,
          status: null,
          expired: false,
          observedAt: new Date().toISOString(),
          source: 'sdk_usage',
        },
      ],
      state: limited ? 'limited' : 'ok',
      limit: limited ? { window: 'five_hour', resetsAt: account.limitedUntil ?? null } : null,
      updatedAt: null,
    } as AccountUsage,
  };
}

export interface Setup {
  /** The accounts, in core's order, the seat's own first. */
  accounts: Account[];
  /** What each turn does. */
  turn: (request: RoomTurnRequest, n: number) => 'fail' | 'answer' | 'post-then-fail' | 'quiet';
  dm?: boolean;
  outsiders?: boolean;
  stranded?: boolean;
  /** The session the seat is already bound to, so the seat has a transcript. */
  bound?: boolean;
  /** The runtime the seat's sessions run on (default Claude Code). */
  runtime?: string;
  /** Holds the move's summary until the test lets it go, to act mid-move. */
  summaryGate?: Promise<void>;
}

export function open(setup: Setup) {
  const settings = new Map<string, SessionSettings>();
  const activity: ReseatActivity[] = [];
  const stranded = new Set<string>();
  /** Accounts a turn has run out on: the store knows them as out from then on. */
  const hit = new Set<string>();
  /** Sessions a turn has run on: only those have a transcript, as in production. */
  const ran = new Set<string>(['old-seat']);
  let moved = 0;
  /** The account each chat the turn port carried on runs on. */
  const carried = new Map<string, string>();
  const accountOfSession = (sessionId: string): string =>
    carried.get(sessionId) ??
    activity.find((a) => a.toSessionId === sessionId)?.toAccountId ??
    setup.accounts[0]!.id;
  let calls = 0;
  const runner: ScriptedTurnRunner = outcomeRunner((request) => {
    calls += 1;
    const what = setup.turn(request, calls);
    if (request.sessionId !== null) ran.add(request.sessionId);
    if (what === 'answer') {
      runner.sayInRoom(request, 'done');
      return { text: 'done' };
    }
    if (what === 'post-then-fail') runner.sayInRoom(request, 'half an answer');
    if (what === 'quiet') return { text: null };
    hit.add(accountOfSession(request.sessionId ?? ''));
    return { text: null, unanswered: 'failed' };
  });
  const accounts: Pick<SeatMoverDeps, 'accountOf' | 'ranking'> = {
    accountOf: async (_runtime, sessionId) => {
      const id = accountOfSession(sessionId);
      const row = ranked(
        setup.accounts.find((a) => a.id === id)!,
        hit.has(id)
      );
      return { id, label: row.label, usage: row.usage };
    },
    ranking: async () => setup.accounts.map((a) => ranked(a, hit.has(a.id))),
  };
  // The turn port's admission, as the space face decides it (DOR-5190): a seat
  // whose open chat's account cannot take the turn goes on in a new chat on the
  // account the rule picks, with the old chat's summary, and the answer says so.
  const play = runner.run.bind(runner);
  const outlook = ruleOutlook(accounts);
  runner.run = async (request) => {
    const from = request.sessionId;
    if ((setup.runtime ?? 'claude-code') !== 'claude-code' || from === null || !ran.has(from)) {
      return play(request);
    }
    const account = accountOfSession(from);
    const answer = await outlook(
      {
        roomId: request.room.id,
        authorId: request.authorId,
        agentPath: request.agentPath,
        sessionId: from,
      },
      { afterLimit: hit.has(account) }
    );
    if (answer.kind !== 'move') return play(request);
    const to = `moved-${(moved += 1)}`;
    carried.set(to, answer.to.id);
    // The computer's new chat starts with the old one's settings (`continueOnAccount`).
    const old = settings.get(from);
    if (old) settings.set(to, old);
    const label = account[0]!.toUpperCase() + account.slice(1);
    const result = await play({
      ...request,
      sessionId: to,
      accountHint: answer.to.id,
      seedContext: ['SUMMARY OF THE OLD SESSION', request.seedContext].filter(Boolean).join('\n\n'),
    });
    return {
      ...result,
      continued: {
        fromChat: from,
        toChat: to,
        from: { id: account, label },
        to: answer.to,
        why: answer.why,
      },
    };
  };
  // eslint-disable-next-line prefer-const
  let harness: ReturnType<typeof createRoomHarness>;
  const mover = new RoomSeatMover({
    reseatSettings,
    rebind: (roomId, authorId, sessionId) =>
      harness.store.rebindRoomSession(roomId, authorId, sessionId),
    runtimeOf: async () => setup.runtime ?? 'claude-code',
    newSeatRuntime: async () => setup.runtime ?? 'claude-code',
    settingsOf: async (id) => settings.get(id) ?? null,
    saveSettings: async (id, value) => {
      settings.set(id, value);
    },
    declaredModes: () => CLAUDE_CODE_CAPABILITIES.permissionModes,
    effectiveModeOf: async () => undefined,
    ...accounts,
    // Held by `summaryGate`, to act while the room decides what follows a limit.
    accountOutlook: async (seat, o) => {
      await setup.summaryGate;
      return ruleOutlook(accounts)(seat, o);
    },
    transcriptState: async (seat) =>
      seat.sessionId === null
        ? 'unknown'
        : stranded.has(seat.sessionId)
          ? 'missing'
          : ran.has(seat.sessionId)
            ? 'present'
            : 'unknown',
    summaryOf: async () => {
      await setup.summaryGate;
      return 'SUMMARY OF THE OLD SESSION';
    },
    recordActivity: (entry) => activity.push(entry),
    newSessionId: () => `moved-${(moved += 1)}`,
  });
  harness = createRoomHarness({
    agents: AGENTS,
    runner,
    // The shipped value. A re-run is still a turn the cascade guard counts, so
    // a turn that posted before it ran out needs room for one more, as it has
    // on a real install; re-seating never raises the cap.
    maxTurnsPerAgentPerCascade: 10,
    usageLimitFor: (sessionId) => {
      const id = accountOfSession(sessionId);
      const account = setup.accounts.find((a) => a.id === id);
      return account?.limitedUntil !== undefined && hit.has(id)
        ? { resetsAt: account.limitedUntil }
        : null;
    },
    seatMover: () => mover,
    roomHasOutsiders: () => setup.outsiders === true,
  });
  const room = harness.service.createRoom(
    setup.dm
      ? { kind: 'dm', title: 'Ana', members: [], agentPaths: ['/agents/ana'] }
      : { kind: 'channel', title: 'Work', members: [], agentPaths: ['/agents/ana', '/agents/bo'] },
    harness.viewer
  );
  const ana = harness.authors.resolveAgent('/agents/ana', 'ana').id;
  const bo = harness.authors.resolveAgent('/agents/bo', 'bo').id;
  if (setup.bound || setup.stranded) {
    harness.store.bindRoomSession(room.id, ana, 'old-seat', new Date().toISOString());
    settings.set('old-seat', { permissionMode: 'acceptEdits', model: 'opus' });
    if (setup.stranded) stranded.add('old-seat');
  }
  const notices = () =>
    harness.service
      .listEntries(room.id, harness.viewer, { limit: 200 })
      .filter((e) => e.kind === 'notice')
      .map((e) => ({ text: e.body.text, notice: e.body.notice }));
  const posts = (text: string) =>
    harness.service
      .listEntries(room.id, harness.viewer, { limit: 200 })
      .filter((e) => e.kind !== 'notice' && e.body.text === text);
  return { harness, room, ana, bo, runner, activity, settings, notices, posts };
}
