/**
 * The person's Claude sign-in list (DOR-3245), mounted at
 * `/api/runtimes/claude-code/signins`: which sign-in each folder holds,
 * confirming a new or changed one, and the two lists only a person fills
 * (organizations and folders DorkOS must never use).
 *
 * Every route takes the person bar ({@link refuseUnlessAccountOwner}): no
 * agent, no API key, and with login on the install owner's own browser
 * session. Agents get 403 at every level; that is a refusal to change a
 * person's setting, never a limit on an agent's own work. No route takes a
 * path or an identity from the caller: both are read on the server.
 *
 * @module routes/account-signin
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { ApiEnv } from '../http/api-chain.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { problem, readJsonBody, validationProblem } from '@dorkos/http-kit';
import { refuseUnlessAccountOwner } from '../lib/caller-authority.js';
import {
  accountSigninPolicy,
  type AccountSigninPolicy,
} from '../services/health/account-signin-policy.js';
import { configManager } from '../services/core/config-manager.js';
import { logConfigWrite } from '../services/core/operator/config-write.js';
import { keepNewAccountOutOfAutoMoves } from '../services/core/usage/account-eligibility-writes.js';
import {
  loginKeyOf,
  readAccountLoginMetadata,
} from '../services/runtimes/claude-code/accounts/account-login-metadata.js';
import { signinAccounts } from '../services/runtimes/connect/signin-accounts.js';
import { noteSigninRepaired } from '../services/observability/index.js';
import { logger } from '../lib/logger.js';

const EmptySchema = z.object({}).strict();
const OrganizationSchema = z
  .object({ orgId: z.uuid(), label: z.string().trim().min(1).max(80) })
  .strict();
const FolderSchema = z.object({ accountId: z.string().min(1) }).strict();

/**
 * The person bar for Claude sign-ins: the refusal to answer with, or
 * `undefined` for the person in the app.
 *
 * @param c - The request's context.
 */
export function refuseSigninPolicyChange(c: Context<ApiEnv>): Response | undefined {
  const refusal = refuseUnlessAccountOwner(honoRequestFacts(c));
  if (!refusal) return undefined;
  return problem(c, refusal === 'not-the-owner' ? 'owner_only' : 'person_only', {
    detail: 'Only you can change Claude sign-ins, in the app.',
  });
}

interface SigninRouteDeps {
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

/** Person-only reads and changes; no route receives a caller-supplied path or identity. */
export function createAccountSigninRoutes(deps: SigninRouteDeps = {}): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  const readPolicy = deps.policy ?? accountSigninPolicy;
  const accounts = deps.accounts ?? signinAccounts;
  const metadata = deps.metadata ?? readAccountLoginMetadata;
  const keepOut = deps.keepOut ?? keepOutOfAutoMoves;
  router.use('*', async (c, next) => {
    const refusal = refuseSigninPolicyChange(c);
    if (refusal) return refusal;
    c.header('Cache-Control', 'no-store');
    if (!readPolicy()) {
      return problem(c, 'temporarily_unavailable', {
        detail: 'Sign-in checks are not ready. Try again.',
      });
    }
    await next();
  });
  router.get('/', (c) => {
    const policy = readPolicy()!;
    return c.json({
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
    });
  });
  router.post('/organizations', async (c) => {
    const body = OrganizationSchema.safeParse(readJsonBody(c));
    if (!body.success) {
      return validationProblem(c, body.error, { detail: 'Enter an organization ID and a label.' });
    }
    readPolicy()!.addOrganization(body.data.orgId, body.data.label);
    return c.json({ ok: true });
  });
  router.delete('/organizations/:id', async (c) => {
    const body = EmptySchema.safeParse(readJsonBody(c, { emptyAs: {} }));
    if (!body.success || !z.uuid().safeParse(c.req.param('id')).success)
      return problem(c, 'invalid_request', { detail: 'Choose an organization from this list.' });
    readPolicy()!.removeOrganization(c.req.param('id'));
    return c.json({ ok: true });
  });
  router.post('/folders', async (c) => {
    const body = FolderSchema.safeParse(readJsonBody(c));
    if (!body.success) {
      return validationProblem(c, body.error, { detail: 'Choose an account from this computer.' });
    }
    const account = accounts().find((row) => row.accountId === body.data.accountId);
    if (!account) return problem(c, 'not_found', { detail: 'That account is not registered.' });
    readPolicy()!.addFolder({
      accountId: account.accountId,
      path: account.path,
      label: account.name,
    });
    return c.json({ ok: true });
  });
  router.delete('/folders/:id', async (c) => {
    const body = EmptySchema.safeParse(readJsonBody(c, { emptyAs: {} }));
    if (!body.success) {
      return validationProblem(c, body.error, { detail: 'Choose a folder from this list.' });
    }
    readPolicy()!.removeFolder(c.req.param('id'));
    return c.json({ ok: true });
  });
  // Confirm a new sign-in, or keep a changed one: both bind what the server reads now.
  router.put('/:id/confirmation', async (c) => {
    const body = EmptySchema.safeParse(readJsonBody(c, { emptyAs: {} }));
    if (!body.success) {
      return validationProblem(c, body.error, { detail: 'Choose a sign-in from this list.' });
    }
    const account = accounts().find((row) => row.accountId === c.req.param('id'));
    if (!account) return problem(c, 'not_found', { detail: 'That account is not registered.' });
    const policy = readPolicy()!;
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
        return problem(c, 'internal_error', { detail: 'Couldn’t save. Try again.' });
      }
    }
    if (!policy.accept(account.path, identity))
      return problem(c, 'conflict', { detail: 'This sign-in can’t be used. Sign in again.' });
    noteSigninRepaired('claude-code', account.path, 'accept');
    return c.json({ ok: true, identity: policy.assess(account.path, identity) });
  });
  return router;
}
