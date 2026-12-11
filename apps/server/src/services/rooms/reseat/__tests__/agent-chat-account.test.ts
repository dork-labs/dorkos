/**
 * Which account an agent's chat out of usage moves to by itself: never the
 * main sign-in, never one a person kept agents off or did not let agents
 * pick, never one at 80% or more of a window, and never one out or signed out.
 */
import { describe, expect, it } from 'vitest';
import type { AccountUsage } from '@dorkos/shared/account-usage';
import type { RankedAccount } from '../../../core/usage/account-ranking.js';
import { AGENT_MOVE_MAX_USED_PCT, pickAgentChatAccount } from '../reseat-accounts.js';

function row(
  id: string,
  opts: {
    weekly?: number | null;
    limited?: true;
    main?: true;
    noAutoMove?: true;
    signedOut?: true;
  } = {}
): RankedAccount {
  return {
    runtime: 'claude-code',
    id,
    label: id,
    color: '#000000',
    eligible: opts.limited !== true,
    reason: '',
    ...(opts.main ? { isDefault: true as const, mainSignIn: true as const } : {}),
    ...(opts.noAutoMove ? { noAutoMove: true as const } : {}),
    ...(opts.signedOut ? { signedOut: true as const } : {}),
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
        {
          key: 'seven_day',
          label: 'Weekly',
          usedPct: opts.weekly === undefined ? 10 : opts.weekly,
          resetsAt: null,
          status: null,
          expired: false,
          observedAt: '2026-11-10T00:00:00.000Z',
          source: 'sdk_usage',
        },
      ],
      state: opts.limited ? 'limited' : 'ok',
      limit: opts.limited ? { window: 'seven_day', resetsAt: null } : null,
      updatedAt: null,
    } as AccountUsage,
  };
}

const RULES = {
  limitedAccountId: 'out',
  mainForAgents: false,
  agentsMayPick: () => true,
  signinHealthy: () => true,
};

describe('pickAgentChatAccount', () => {
  it('picks the best-ranked account with room, never the one that ran out', () => {
    expect(pickAgentChatAccount([row('out', { limited: true }), row('spare')], RULES)).toBe(
      'spare'
    );
  });

  it('never the main sign-in, unless the person lets agents use it', () => {
    const ranking = [row('main', { main: true }), row('spare', { weekly: 50 })];
    expect(pickAgentChatAccount(ranking, RULES)).toBe('spare');
    expect(pickAgentChatAccount([row('main', { main: true })], RULES)).toBeNull();
    expect(
      pickAgentChatAccount([row('main', { main: true })], { ...RULES, mainForAgents: true })
    ).toBe('main');
  });

  it('never an account a person kept agents off, or did not let agents pick', () => {
    expect(pickAgentChatAccount([row('kept', { noAutoMove: true })], RULES)).toBeNull();
    expect(
      pickAgentChatAccount([row('closed'), row('open')], {
        ...RULES,
        agentsMayPick: (id) => id === 'open',
      })
    ).toBe('open');
  });

  it(`never one at ${AGENT_MOVE_MAX_USED_PCT}% or more of a window; unmeasured usage is still worth trying`, () => {
    expect(pickAgentChatAccount([row('busy', { weekly: 80 })], RULES)).toBeNull();
    expect(
      pickAgentChatAccount([row('busy', { weekly: 80 }), row('ok', { weekly: 79 })], RULES)
    ).toBe('ok');
    expect(pickAgentChatAccount([row('fresh', { weekly: null })], RULES)).toBe('fresh');
  });

  it('never one that is out or signed out', () => {
    expect(pickAgentChatAccount([row('also-out', { limited: true })], RULES)).toBeNull();
    expect(pickAgentChatAccount([row('gone', { signedOut: true })], RULES)).toBeNull();
  });
});
