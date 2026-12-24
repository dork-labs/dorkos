/**
 * Where the person's Claude sign-in list on the capability mount reads and writes
 * (`services/core/runtime-doors/signin-capabilities.ts`, DOR-3245, DOR-4978): the sign-in
 * policy, the account registry and the folder metadata the hand routes called, wired in by the
 * composition layer so the front-door module imports no runtime code.
 *
 * Who may call is the capability's own bar (`account-owner`); this file only does the work. No
 * method takes a path or an identity from the caller: both are read on the server.
 *
 * @module routes/account-signin
 */
import {
  accountSigninPolicy,
  type AccountSigninPolicy,
} from '../services/health/account-signin-policy.js';
import { configManager } from '../services/core/config-manager.js';
import { logConfigWrite } from '../services/core/operator/config-write.js';
import { keepNewAccountOutOfAutoMoves } from '../services/core/usage/account-eligibility-writes.js';
import type { SigninPort } from '../services/core/runtime-doors/signin-capabilities.js';
import {
  loginKeyOf,
  readAccountLoginMetadata,
} from '../services/runtimes/claude-code/accounts/account-login-metadata.js';
import { signinAccounts } from '../services/runtimes/connect/signin-accounts.js';
import { noteSigninRepaired } from '../services/telemetry/index.js';
import { logger } from '../lib/logger.js';

/** What the sign-in port reads; each defaults to the running server's own. */
export interface SigninPortDeps {
  policy?: () => AccountSigninPolicy | undefined;
  accounts?: typeof signinAccounts;
  metadata?: typeof readAccountLoginMetadata;
  /** Keep a newly confirmed account out of automatic moves; see {@link keepOutOfAutoMoves}. */
  keepOut?: (accountId: string) => void;
}

/**
 * Keep an account out of automatic moves on its first confirmation, and log
 * the config write the way every purpose-built writer does.
 *
 * @param accountId - The registry id of the account just confirmed.
 */
function keepOutOfAutoMoves(accountId: string): void {
  const before = configManager.get('runtimes');
  if (!keepNewAccountOutOfAutoMoves(configManager, accountId)) return;
  logConfigWrite('a sign-in confirmation', 'runtimes', before, configManager.get('runtimes'));
}

/**
 * The sign-in port the running server serves the sign-in list from.
 *
 * @param deps - See {@link SigninPortDeps}; tests hand in their own policy and registry.
 * @returns The port. Every method but `ready` assumes the policy has loaded (the capability
 *   asks `ready` first).
 */
export function accountSigninPort(deps: SigninPortDeps = {}): SigninPort {
  const readPolicy = deps.policy ?? accountSigninPolicy;
  const accounts = deps.accounts ?? signinAccounts;
  const metadata = deps.metadata ?? readAccountLoginMetadata;
  const keepOut = deps.keepOut ?? keepOutOfAutoMoves;
  const policyOf = () => readPolicy()!;
  return {
    ready: () => readPolicy() !== undefined,
    list: () => {
      const policy = policyOf();
      return {
        ...policy.snapshot(),
        accounts: accounts().map((account) => {
          const identity = policy.neverUses(account.path) ? null : metadata(account.path);
          return {
            ...account,
            identity: policy.assess(account.path, identity),
            // Two folders on one login share one plan (DOR-3115); the key names neither.
            ...(identity ? { login: loginKeyOf(identity) } : {}),
          };
        }),
      };
    },
    addOrganization: (orgId, label) => policyOf().addOrganization(orgId, label),
    removeOrganization: (orgId) => policyOf().removeOrganization(orgId),
    addFolder: (accountId) => {
      const account = accounts().find((row) => row.accountId === accountId);
      if (!account) return 'not-registered';
      policyOf().addFolder({
        accountId: account.accountId,
        path: account.path,
        label: account.name,
      });
      return 'added';
    },
    removeFolder: (accountId) => policyOf().removeFolder(accountId),
    confirm: (accountId) => {
      const account = accounts().find((row) => row.accountId === accountId);
      if (!account) return { outcome: 'not-registered' };
      const policy = policyOf();
      const identity = policy.neverUses(account.path) ? null : metadata(account.path);
      // A folder confirmed for the first time starts kept out of automatic moves
      // (DOR-3418), before it can be picked: the person lets agents in with the
      // Settings switch. A changed sign-in in a folder already in use keeps its rule.
      if (policy.assess(account.path, identity).state === 'unconfirmed') {
        try {
          keepOut(account.accountId);
        } catch (err) {
          logger.error('[account-signin] could not keep a new account out of automatic moves', {
            err: String(err),
          });
          return { outcome: 'keep-out-failed' };
        }
      }
      if (!policy.accept(account.path, identity)) return { outcome: 'refused' };
      noteSigninRepaired('claude-code', account.path, 'accept');
      return { outcome: 'confirmed', identity: policy.assess(account.path, identity) };
    },
  };
}
