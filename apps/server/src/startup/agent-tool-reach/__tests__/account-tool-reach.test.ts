/**
 * Which accounts an agent may be proposed onto as its standing default
 * (DOR-3591, Security M1 and Q1): the one shared filter, with the main sign-in
 * and DorkOS credits judged by folder, `null` judged as what it resolves to,
 * and never-use folders, kept-out accounts and unknown ids refused. An account
 * that is out or signed out may be proposed, and says so.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decideTurnAccount } from '@dorkos/shared/turn-account';
import { ACCOUNT_PROPOSAL_REFUSALS, judgeProposedAccount } from '../account-tool-reach.js';
import { coreRanking } from '../../../services/core/usage/account-ranking.js';
import { setAccountUsageStore } from '../../../services/core/usage/current-usage-store.js';
import { installStore } from '../../../services/core/usage/__tests__/account-ranking.fixtures.js';
import { __resetAccountAdvisorForTests } from '../../../services/core/usage/account-advisor.js';
import { creditsClaudeRoot } from '../../../services/runtimes/claude-code/credits-root.js';
import { initAccountSigninPolicy } from '../../../services/health/account-signin-policy.js';
import {
  recordAccountSignin,
  resetAccountSignins,
} from '../../../services/observability/account-signin-state.js';
import {
  accountFactOf,
  moveTargetFacts,
  pickReseatAccount,
} from '../../../services/rooms/reseat/reseat-accounts.js';

let home: string;
let agentHome: string;

const judge = (accountId: string | null, mainForAgents = false) =>
  judgeProposedAccount(accountId, {
    runtime: 'claude-code',
    home: agentHome,
    agentId: '01AGENT',
    mainForAgents,
  });

beforeEach(() => {
  __resetAccountAdvisorForTests();
  resetAccountSignins();
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'account-proposal-')));
  agentHome = path.join(home, 'agent');
  fs.mkdirSync(agentHome);
  vi.stubEnv('DORK_HOME', home);
  // The machine default (`default`, Main) is this folder, whatever the shell running the test uses.
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(home, 'main'));
});

afterEach(() => {
  setAccountUsageStore(undefined);
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('an account an agent may be proposed onto (M1)', () => {
  it('allows a registered account, named by its label', async () => {
    installStore([{ id: 'client', weekly: 10 }]);
    expect(await judge('client')).toEqual({
      ok: true,
      account: { id: 'client', label: 'CLIENT' },
      state: null,
    });
  });

  it('refuses an unknown account and DorkOS credits by id', async () => {
    installStore([{ id: 'client', weekly: 10 }]);
    expect(await judge('ghost')).toEqual({ ok: false, reason: ACCOUNT_PROPOSAL_REFUSALS.unknown });
    expect(await judge('dorkos-credits')).toEqual({
      ok: false,
      reason: ACCOUNT_PROPOSAL_REFUSALS.credits,
    });
  });

  it('refuses an account a person kept out of automatic moves', async () => {
    installStore([{ id: 'ab1', weekly: 10, noAutoMove: true }]);
    expect(await judge('ab1')).toEqual({ ok: false, reason: ACCOUNT_PROPOSAL_REFUSALS.keptOut });
  });

  it('judges the main sign-in by its folder: an alias row is Main, refused unless the switch is on', async () => {
    installStore([
      { id: 'main-row', isDefault: true, folder: '/home/me/.claude', weekly: 0 },
      { id: 'twin', folder: '/home/me/.claude', weekly: 0 },
    ]);
    expect(await judge('twin')).toEqual({ ok: false, reason: ACCOUNT_PROPOSAL_REFUSALS.main });
    expect(await judge('main-row')).toEqual({ ok: false, reason: ACCOUNT_PROPOSAL_REFUSALS.main });
    expect(await judge('twin', true)).toMatchObject({ ok: true, account: { id: 'twin' } });
  });

  it('judges credits by folder: a row on the credits folder, or a link to it, is credits', async () => {
    fs.mkdirSync(creditsClaudeRoot(), { recursive: true });
    const link = path.join(home, 'looks-like-mine');
    fs.symlinkSync(creditsClaudeRoot(), link);
    installStore([
      { id: 'paid', folder: creditsClaudeRoot(), weekly: 10 },
      { id: 'linked', folder: link, canonicalPath: null, weekly: 10 },
    ]);
    for (const id of ['paid', 'linked']) {
      expect(await judge(id, true)).toEqual({
        ok: false,
        reason: ACCOUNT_PROPOSAL_REFUSALS.credits,
      });
    }
  });

  it('refuses an alias of a folder a person excluded from DorkOS', async () => {
    const excluded = path.join(home, 'off-limits');
    fs.mkdirSync(excluded);
    const alias = path.join(home, 'alias');
    fs.symlinkSync(excluded, alias);
    const policyHome = path.join(home, 'policy');
    fs.mkdirSync(policyHome);
    fs.writeFileSync(
      path.join(policyHome, 'account-signin-policy.json'),
      JSON.stringify({
        deniedOrganizations: [],
        neverUseFolders: [{ accountId: 'ab1', path: excluded, label: 'AB1' }],
        bindings: {},
      })
    );
    initAccountSigninPolicy(policyHome);
    try {
      installStore([{ id: 'sneaky', folder: alias, canonicalPath: null, weekly: 10 }]);
      expect(await judge('sneaky', true)).toEqual({
        ok: false,
        reason: ACCOUNT_PROPOSAL_REFUSALS.signin,
      });
    } finally {
      initAccountSigninPolicy(path.join(home, 'no-policy'));
    }
  });

  it('judges null as the account the default resolves to: Main, refused with the switch off', async () => {
    installStore([
      { id: 'default', implicit: true, folder: path.join(home, 'main'), weekly: 0 },
      { id: 'client', weekly: 10 },
    ]);
    expect(await judge(null)).toEqual({ ok: false, reason: ACCOUNT_PROPOSAL_REFUSALS.main });
    expect(await judge(null, true)).toMatchObject({
      ok: true,
      account: { id: 'default', label: 'DEFAULT' },
    });
  });
});

describe('an account that is out or signed out (Q1)', () => {
  it('may be proposed as a standing default, and its state goes on the card', async () => {
    installStore([
      { id: 'spent', state: 'limited', weekly: 100, resetsAt: '2026-12-01T15:00:00' },
      { id: 'gone', weekly: 10 },
    ]);
    recordAccountSignin('claude-code', '/accounts/gone', 'signed-out');
    const spent = await judge('spent');
    expect(spent).toMatchObject({ ok: true, state: expect.stringMatching(/^out until /) });
    expect(await judge('gone')).toMatchObject({ ok: true, state: 'signed out' });
  });
});

describe('once the default is out or signed out, with the switch off (DOR-5190 row)', () => {
  it('never moves the work onto the main sign-in or credits, judged by folder', () => {
    fs.mkdirSync(creditsClaudeRoot(), { recursive: true });
    installStore([
      { id: 'proposed', state: 'limited', weekly: 100 },
      { id: 'main-row', isDefault: true, folder: '/home/me/.claude', weekly: 0 },
      { id: 'twin', folder: '/home/me/.claude', weekly: 0 },
      { id: 'paid', folder: creditsClaudeRoot(), weekly: 0 },
    ]);
    const ranking = coreRanking('claude-code', null);
    const current = ranking.find((row) => row.id === 'proposed')!;
    const facts = {
      ledger: true as const,
      chatOpen: false,
      current: accountFactOf(current, 0),
      others: moveTargetFacts(ranking, 'claude-code', 'proposed', () => 0),
    };
    const answer = decideTurnAccount(facts, {
      opensChat: true,
      personsOwn: false,
      protectedStart: false,
      afterLimit: false,
      mainForAgents: false,
      pin: null,
      now: Date.now(),
    });
    expect(answer).toMatchObject({ kind: 'wait', onlyMainHadRoom: true });
    // A room seat's move reads the same filter.
    expect(
      pickReseatAccount(
        ranking,
        { runtime: 'claude-code', currentAccountId: 'proposed' },
        {
          mainForAgents: false,
        }
      )
    ).toMatchObject({ kind: 'none' });
  });
});
