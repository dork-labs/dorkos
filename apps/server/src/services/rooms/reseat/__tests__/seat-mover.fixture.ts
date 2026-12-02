/**
 * The seat mover's test world: account rows, a mover whose ports are doubles,
 * and the turn account rule over the mover's own ranking, as the space face
 * answers it (DOR-5190).
 */
import type { AccountUsage } from '@dorkos/shared/account-usage';
import type { SessionSettings } from '@dorkos/shared/schemas';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { SIGNED_OUT_REASON, type RankedAccount } from '../../../core/usage/account-ranking.js';
import { previewAccountOf } from '../../../runs/account-preview.js';
import { accountFactOf, moveTargetFacts } from '../reseat-accounts.js';
import { RoomSeatMover, type ReseatActivity, type SeatMoverDeps } from '../seat-mover.js';
import { reseatSettings } from '../../../session/fleet/carry-over-power.js';

/** One ranked account, described by what a test cares about. */
export function row(
  id: string,
  opts: { limited?: boolean; fiveHour?: number; noAutoMove?: true; signedOut?: true } = {}
): RankedAccount {
  return {
    runtime: 'claude-code',
    id,
    label: id,
    color: '#000000',
    eligible: !opts.limited,
    // What core's ranking says beside an account last seen signed out (DOR-4439).
    reason: opts.signedOut ? SIGNED_OUT_REASON : '',
    ...(opts.noAutoMove ? { noAutoMove: true as const } : {}),
    ...(opts.signedOut ? { signedOut: true as const } : {}),
    usage: {
      accountId: id,
      label: id,
      path: `/accounts/${id}`,
      windows: [
        {
          key: 'five_hour',
          label: '5-hour',
          usedPct: opts.fiveHour ?? 10,
          resetsAt: null,
          status: null,
          expired: false,
          observedAt: '2026-10-20T00:00:00.000Z',
          source: 'sdk_usage',
        },
      ],
      state: opts.limited ? 'limited' : 'ok',
      limit: opts.limited ? { window: 'five_hour', resetsAt: null } : null,
      spend: null,
    } as AccountUsage,
  };
}

/**
 * The turn account rule over the mover's own ranking and account, as the space
 * face answers it for a seat's open chat (`previewAccount` with `carriesOn`).
 */
export function ruleOutlook(
  deps: Pick<SeatMoverDeps, 'ranking' | 'accountOf'>
): NonNullable<SeatMoverDeps['accountOutlook']> {
  return async (seat, { afterLimit }) => {
    const rows = await deps.ranking('claude-code', seat.agentPath);
    const { id } = await deps.accountOf('claude-code', seat.sessionId, seat.agentPath);
    const current = rows.find((r) => r.id === id);
    if (!current) return { kind: 'stay' };
    const facts = {
      ledger: true as const,
      chatOpen: true,
      current: accountFactOf(current, 0),
      others: moveTargetFacts(rows, 'claude-code', current.id, () => 0),
    };
    return previewAccountOf(
      facts,
      { pinned: false, afterLimit, carriesOn: true, now: Date.now() },
      { mainForAgents: false }
    );
  };
}

/** A mover whose ports are doubles; its automatic moves ask the real rule. */
export function mover(overrides: Partial<SeatMoverDeps> = {}) {
  const settings = new Map<string, SessionSettings>();
  const bound = new Map<string, string>();
  const activity: ReseatActivity[] = [];
  const ranking = [row('claude4', { limited: true }), row('claude3')];
  const accounts: Pick<SeatMoverDeps, 'ranking' | 'accountOf'> = {
    accountOf: async () => ({ id: 'claude4', label: 'claude4', usage: ranking[0]!.usage }),
    ranking: async () => ranking,
    ...overrides,
  };
  const m = new RoomSeatMover({
    reseatSettings,
    accountOutlook: ruleOutlook(accounts),
    rebind: (roomId, authorId, sessionId) => {
      bound.set(`${roomId}/${authorId}`, sessionId);
      return true;
    },
    runtimeOf: async () => 'claude-code',
    newSeatRuntime: async () => 'claude-code',
    settingsOf: async (id) => settings.get(id) ?? null,
    saveSettings: async (id, value) => {
      settings.set(id, value);
    },
    declaredModes: () => CLAUDE_CODE_CAPABILITIES.permissionModes,
    effectiveModeOf: async () => undefined,
    accountOf: async () => ({ id: 'claude4', label: 'claude4', usage: ranking[0]!.usage }),
    ranking: async () => ranking,
    transcriptState: async () => 'present',
    summaryOf: async () => 'SUMMARY',
    recordActivity: (entry) => activity.push(entry),
    newSessionId: () => 'new-seat',
    ...overrides,
  });
  return { m, settings, bound, activity };
}

/** The seat most cases move. */
export const SEAT = {
  roomId: 'room-1',
  authorId: 'ana',
  agentPath: '/agents/ana',
  sessionId: 'old-seat',
};
/** A turn that ran into a limit before it posted anything. */
export const OPTS = { alreadyPosted: false };
