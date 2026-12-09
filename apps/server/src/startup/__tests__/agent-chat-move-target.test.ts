/**
 * The account an agent's chat out of usage moves to, read from this Mac's
 * accounts and settings: only a routable account a person let agents pick,
 * never the main sign-in unless the person allows it, and nowhere when the
 * working folder bills per token.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AccountUsage } from '@dorkos/shared/account-usage';
import { setAccountUsageStore } from '../../services/core/usage/current-usage-store.js';
import type { AccountUsageStore } from '../../services/core/usage/account-usage-store.js';
import type { RuntimeAccount } from '../../services/core/usage/runtime-accounts.js';
import { agentChatMoveTarget, type AgentChatMoveEnv } from '../turn-account-facts.js';

interface Fixture {
  id: string;
  limited?: true;
  agentsMayPick?: true;
  routable?: false;
  isDefault?: true;
}

let fixtures: Fixture[] = [];

function usageOf(f: Fixture): AccountUsage {
  return {
    runtime: 'claude-code',
    accountId: f.id,
    path: `/accounts/${f.id}`,
    label: f.id,
    color: '#123456',
    subscriptionType: null,
    plan: null,
    credits: null,
    spend: null,
    windows: [],
    state: f.limited ? 'limited' : 'ok',
    limit: f.limited ? { window: 'seven_day', resetsAt: null } : null,
    updatedAt: null,
  } as AccountUsage;
}

function accountOf(f: Fixture): RuntimeAccount {
  return {
    runtime: 'claude-code',
    id: f.id,
    path: `/accounts/${f.id}`,
    canonicalPath: `/accounts/${f.id}`,
    label: f.id,
    color: '#123456',
    storedColor: null,
    routable: f.routable !== false,
    implicit: false,
    isDefault: f.isDefault === true,
    ledgerId: f.id,
    ...(f.agentsMayPick ? { agentsMayPick: true as const } : {}),
  } as RuntimeAccount;
}

function env(opts: { mainForAgents?: boolean; billsOwnPlan?: boolean } = {}): AgentChatMoveEnv {
  return {
    config: {
      get: (key) =>
        key === 'runtimes' ? { agentsUseMainSignIn: opts.mainForAgents === true } : undefined,
    },
    billsOwnPlan: () => opts.billsOwnPlan !== false,
  };
}

const LIMITED = {
  cwd: '/work/made-up-project',
  limit: { accountId: 'out' },
} as Parameters<typeof agentChatMoveTarget>[0];

beforeEach(() => {
  setAccountUsageStore({
    listAccounts: (runtime: string) => (runtime === 'claude-code' ? fixtures.map(accountOf) : []),
    usageOfAccount: (a: RuntimeAccount) => usageOf(fixtures.find((f) => f.id === a.id)!),
    peek: () => [],
    usageAtPath: () => null,
    onChange: () => () => undefined,
  } as unknown as AccountUsageStore);
});

afterEach(() => setAccountUsageStore(undefined));

describe('agentChatMoveTarget', () => {
  it('picks an account a person let agents pick, never the one that ran out', async () => {
    fixtures = [
      { id: 'out', limited: true, agentsMayPick: true },
      { id: 'spare', agentsMayPick: true },
    ];
    expect(await agentChatMoveTarget(LIMITED, env())).toBe('spare');
  });

  it('never one a person did not let agents pick, or one not routable', async () => {
    fixtures = [{ id: 'closed' }, { id: 'hidden', agentsMayPick: true, routable: false }];
    expect(await agentChatMoveTarget(LIMITED, env())).toBeNull();
  });

  it('never the main sign-in, unless the person lets agents use it', async () => {
    fixtures = [{ id: 'main', isDefault: true, agentsMayPick: true }];
    expect(await agentChatMoveTarget(LIMITED, env())).toBeNull();
    expect(await agentChatMoveTarget(LIMITED, env({ mainForAgents: true }))).toBe('main');
  });

  it('nowhere when the working folder bills per token', async () => {
    fixtures = [{ id: 'spare', agentsMayPick: true }];
    expect(await agentChatMoveTarget(LIMITED, env({ billsOwnPlan: false }))).toBeNull();
  });
});
