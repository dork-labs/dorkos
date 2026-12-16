/**
 * Which accounts a session may launch or continue on, in what order (spec
 * `claude-account-fleet` D9 "Ranking", D5 "Account check").
 *
 * {@link rankAccounts} asks the account advisor when one is registered and
 * validates its answer; without one, or when it fails, core's default ranks by
 * weekly headroom. {@link checkAccountLaunch} is the gate for an account an
 * AGENT or a RELAY message names. With an advisor registered, the advisor
 * decides, though never the main sign-in unless the person lets agents use
 * it. Without one, an agent's pick follows core's own opt-in rule (only an
 * account a person let agents pick, DOR-5033), and a relay message's pick is
 * refused, because anyone outside can write one. A person's own pick never
 * goes through it.
 *
 * **Only accounts that may work in the project are ever ranked** (spec
 * `flow-multiproject` §8.4). The candidates are filtered by the account rules
 * before anyone ranks them, so the advisor only sees eligible accounts, and
 * its answer is filtered again. The context's folder is resolved to a project
 * once per ranking; an empty folder is "no project".
 *
 * @module services/core/usage/account-ranking
 */
import {
  CREDITS_ACCOUNT_ID,
  LEDGER_RUNTIMES,
  type AccountUsage,
  type LedgerRuntime,
} from '@dorkos/shared/account-usage';
import type {
  AccountCandidate,
  AdvisorContext,
  AdvisorRanking,
} from '@dorkos/extension-api/server';
import {
  callAdvisor,
  hasAccountAdvisor,
  toExtensionAccountUsage,
  validateAdvisorRanking,
} from './account-advisor.js';
import type { ProjectRef } from '@dorkos/shared/project-schemas';
import { configManager } from '../config-manager.js';
import {
  accountEligibility,
  joinNames,
  NOT_USED_IN_ANY_PROJECT,
  projectOfFolder,
  refusalFor,
  type EligibilityConfigReader,
  type Ineligible,
} from './account-eligibility.js';
import { getAccountUsageStore } from './current-usage-store.js';
import { isMainSignIn, type RuntimeAccount } from './runtime-accounts.js';
import { mayAutoPickClaudeRoot } from '../../runtimes/claude-code/accounts/account-login-metadata.js';
import { isCreditsClaudeRoot } from '../../runtimes/claude-code/credits-root.js';
import { accountSigninState } from '../../telemetry/account-signin-state.js';

/** One ranked account, with what a surface needs to show it. */
export interface RankedAccount {
  /** The runtime the account belongs to (another runtime is a cross-runtime fallback). */
  runtime: string;
  /** The registry id, or `default` for a runtime's standalone implicit account. */
  id: string;
  /** What the operator calls the account, or `null` when unnamed. */
  label: string | null;
  /** The resolved display color. */
  color: string;
  /** The account's current usage. */
  usage: AccountUsage;
  /** Whether work may go to it now. */
  eligible: boolean;
  /** Why, in plain words. */
  reason: string;
  /** The advisor's badge, when it gave one. */
  badge?: 'recommended' | 'reserved';
  /** `true` for an account that may not work in the project ({@link notAllowedAccounts}). */
  notAllowed?: true;
  /**
   * `true` for an account a person kept out of automatic moves: a room seat
   * whose account runs out never moves here on its own (`reseat-accounts.ts`).
   */
  noAutoMove?: true;
  /**
   * `true` for the runtime's main account (`<runtime>:default` names it): an agent never moves
   * its own seat here (DOR-3145), whatever id the account carries.
   */
  isDefault?: true;
  /**
   * `true` for an account on the runtime's main sign-in's folder, whatever its
   * id: the main row, its alias, or any other row on that folder
   * ({@link isMainSignIn}). Automatic picks and an agent's own choices judge
   * Main by this, never by the id alone (DOR-3591 M1).
   */
  mainSignIn?: true;
  /**
   * `true` for a row whose folder is DorkOS credits' (directly or through a
   * link): credits, whatever the row's id, and never an automatic pick.
   */
  creditsFolder?: true;
  /**
   * `true` for an account a turn or a login last saw signed out (DOR-4439). It
   * stays `eligible` for a person's own pick, with "Signed out" as its reason;
   * nothing picks it on its own ({@link mayAutoPick}).
   */
  signedOut?: true;
}

/** The answer to {@link rankAccounts}. */
export interface AccountRanking {
  /** Eligible accounts first, in the order to offer them; hidden accounts are absent. */
  accounts: RankedAccount[];
  /** The account to suggest first, or `null` when none is eligible. */
  recommendedId: string | null;
  /** True when the registered advisor's ranking was used, false for core's default. */
  advised: boolean;
}

/** What an agent or relay launch names, for {@link checkAccountLaunch}. */
export interface AccountLaunchRequest {
  /** The account named. */
  accountId: string;
  /** The working directory of the session being launched. */
  cwd: string;
  /** The runtime the session runs on. */
  runtime: string;
  /** Who named it: an agent (`session_start`) or a relay message. */
  caller: 'agent' | 'relay';
}

/** The answer to {@link checkAccountLaunch}. */
export type AccountLaunchDecision = { allowed: true } | { allowed: false; reason: string };

/** Refusal of a relay message's account when no advisor is registered (spec D6). */
export const NO_ADVISOR_REASON = 'A message can pick an account only when Flow allows it.';

/**
 * Refusal of the runtime's main sign-in for an agent or a relay message: with no
 * advisor always (DOR-5033), with one unless the person lets agents use it.
 *
 * @internal Exported for testing.
 */
export const MAIN_ACCOUNT_REASON = 'Agents can’t pick the main sign-in. Name another account.';

/** Refusal of an account no person opened to agents (`agentsMayPick`), with no advisor registered. */
const NOT_LET_REASON = 'A person hasn’t let agents pick this account. Ask them in Settings.';

/** Refusal of an account a person kept agents off (`noAutoMove`), with no advisor registered. */
const KEPT_OFF_REASON = 'A person kept agents off this account.';

/** Refusal of DorkOS credits for an agent: only a person picks them. */
const CREDITS_REASON = 'Only a person can pick DorkOS credits.';

/** Refusal when the advisor throws, times out or answers nonsense (spec D5). */
export const ADVISOR_FAILED_REASON = 'The account policy could not be checked.';

/** Refusal when the advisor's ranking leaves the named account out. */
export const ACCOUNT_HIDDEN_REASON = 'The account policy does not offer this account.';

/** Why a Claude account DorkOS may not pick on its own is not offered first. */
export const SIGNIN_NEEDS_REVIEW_REASON = 'Sign-in needs review';

/**
 * The hint beside an account a turn or a login last saw signed out (DOR-4439).
 *
 * @internal Exported for testing.
 */
export const SIGNED_OUT_REASON = 'Signed out';

/** Whether a Claude folder's sign-in is confirmed, or known before the upgrade (DOR-3245). */
function identityAllowsAutoPick(runtime: string, root: string | null): boolean {
  if (runtime !== 'claude-code') return true;
  return root === null || isCreditsClaudeRoot(root) || mayAutoPickClaudeRoot(root);
}

/**
 * Whether a turn or a login last saw this folder signed out, with nothing
 * since proving it works. Nothing observed since boot ('unknown') is not.
 * What clears it: a turn that works there, a DorkOS sign-in, or (DOR-4425) a
 * usage check that reads plan limits, which also runs when the folder's sign-in
 * file changes, so a sign-in made in a terminal is noticed too.
 */
function seenSignedOut(runtime: string, root: string | null): boolean {
  return accountSigninState(runtime, root ?? undefined) === 'signed-out';
}

/** The folder an account's sign-in is keyed by. */
function signinRoot(account: Pick<RuntimeAccount, 'path' | 'canonicalPath'>): string | null {
  return account.canonicalPath ?? account.path;
}

/**
 * Whether DorkOS may pick a registry row's sign-in on its own: what failover
 * asks of an advisor's `auto` target, when it is planned and again when it
 * fires. The credits row passes the identity check, as before; credits are
 * kept out of automatic picks elsewhere. Not last seen signed out (DOR-4439).
 *
 * @param account - The account's runtime and folder.
 */
export function signinAllowsAutoPick(
  account: Pick<RuntimeAccount, 'runtime' | 'path' | 'canonicalPath'>
): boolean {
  const root = signinRoot(account);
  return identityAllowsAutoPick(account.runtime, root) && !seenSignedOut(account.runtime, root);
}

/**
 * Whether DorkOS may pick this Claude folder's sign-in on its own (DOR-3245,
 * DOR-4439): confirmed or known before the upgrade, and not last seen signed
 * out. What the launch ladder's automatic rungs and a room seat's recovery ask.
 * Stricter than {@link signinAllowsAutoPick}: the credits folder gets no pass
 * here, so an automatic rung or recovery never starts spending (Security on
 * DOR-4439). It never refuses a turn by itself: an account a person names
 * still runs (an agent's or relay's named account is checked by
 * {@link checkAccountLaunch}).
 *
 * @param root - The Claude account folder.
 */
export function mayAutoPickClaudeFolder(root: string): boolean {
  return mayAutoPickClaudeRoot(root) && !seenSignedOut('claude-code', root);
}

/**
 * Whether DorkOS may hand work to a ranked account on its own: eligible, and
 * not last seen signed out. The one check every automatic pick from a ranking
 * reads (failover, auto-handoff, room reseat, beats, the work queue, the
 * advisor's recommendation, an agent's or relay's named account). A person's
 * own pick reads `eligible` alone, so a signed-out account stays theirs to choose.
 *
 * @param row - The ranked account.
 */
export function mayAutoPick(row: Pick<RankedAccount, 'eligible' | 'signedOut'>): boolean {
  return row.eligible && row.signedOut !== true;
}

/**
 * The reason a row shows: the sign-in review first, then "Signed out" for an
 * account that could otherwise take work, then the ranker's own words.
 */
function signinReason(
  identityOk: boolean,
  eligible: boolean,
  signedOut: boolean,
  own: string
): string {
  if (!identityOk) return SIGNIN_NEEDS_REVIEW_REASON;
  return eligible && signedOut ? SIGNED_OUT_REASON : own;
}

function isLedgerRuntime(runtime: string): runtime is LedgerRuntime {
  return (LEDGER_RUNTIMES as readonly string[]).includes(runtime);
}

/** A routable account with its current usage. */
interface Candidate {
  account: RuntimeAccount;
  usage: AccountUsage;
}

/** Whether an account may work in the project (spec `flow-multiproject` §8.2). */
function mayWorkIn(
  account: RuntimeAccount,
  project: ProjectRef | null,
  config: EligibilityConfigReader = configManager
): boolean {
  return accountEligibility(config, account.runtime, account.id, project).eligible;
}

/**
 * The routable accounts of one runtime that may work in the project, in
 * registry order, each with its usage.
 */
function candidatesOf(
  runtime: string,
  project: ProjectRef | null,
  config: EligibilityConfigReader = configManager
): Candidate[] {
  const store = getAccountUsageStore();
  if (!store || !isLedgerRuntime(runtime)) return [];
  return store
    .listAccounts(runtime)
    .filter((account) => account.routable && mayWorkIn(account, project, config))
    .map((account) => ({ account, usage: store.usageOfAccount(account) }));
}

function usedPct(usage: AccountUsage, key: string): number | null {
  return usage.windows.find((w) => w.key === key)?.usedPct ?? null;
}

/**
 * A reset time as a person reads it at a glance, in the server's local time:
 * `Tue 3pm`, or `Tue 3:30pm` off the hour.
 *
 * @param iso - An ISO timestamp.
 * @returns The short form, or `null` for an unparsable time.
 */
export function formatShortLocalTime(iso: string): string | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const weekday = at.toLocaleDateString('en-US', { weekday: 'short' });
  const hours = at.getHours();
  const minutes = at.getMinutes();
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  const clock = minutes === 0 ? `${hour12}` : `${hour12}:${String(minutes).padStart(2, '0')}`;
  return `${weekday} ${clock}${hours < 12 ? 'am' : 'pm'}`;
}

/** Core's plain-words reason for an account's place in the default ranking. */
function defaultReason(usage: AccountUsage, eligible: boolean): string {
  if (!eligible) {
    const resetsAt = usage.limit?.resetsAt;
    const when = resetsAt ? formatShortLocalTime(resetsAt) : null;
    return when ? `Out until ${when}` : 'Out of usage';
  }
  const weekly = usedPct(usage, 'seven_day');
  if (weekly === null) return 'Usage unknown';
  const left = Math.round(Math.min(100, Math.max(0, 100 - weekly)));
  return `${left}% of the week left`;
}

/** Headroom for sorting: known values descending, unknown after every known one. */
function compareHeadroom(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

function headroom(usage: AccountUsage, key: string): number | null {
  const used = usedPct(usage, key);
  return used === null ? null : 100 - used;
}

/**
 * Core's default ranking: every candidate except `excludeAccountId`; eligible
 * unless its usage reads `limited`; eligible first (a signed-out one after the
 * rest) by weekly headroom (unknown after known), then 5-hour headroom, then
 * registry order; ineligible after.
 */
function defaultRanking(
  ctx: AdvisorContext,
  project: ProjectRef | null,
  config: EligibilityConfigReader = configManager
): AccountRanking {
  const candidates = candidatesOf(ctx.runtime, project, config);
  // Main and credits are judged by folder, the way an agent's named pick is (DOR-5033).
  const listed = isLedgerRuntime(ctx.runtime)
    ? (getAccountUsageStore()?.listAccounts(ctx.runtime) ?? [])
    : [];
  const rows = candidates
    .filter(({ account }) => account.id !== ctx.excludeAccountId)
    .map(({ account, usage }, order) => {
      const folder = signinRoot(account);
      const identityOk = identityAllowsAutoPick(account.runtime, signinRoot(account));
      const signedOut = seenSignedOut(account.runtime, signinRoot(account));
      const eligible = usage.state !== 'limited' && identityOk;
      return {
        order,
        row: {
          runtime: account.runtime,
          id: account.id,
          label: account.label,
          color: account.color,
          usage,
          eligible,
          reason: signinReason(identityOk, eligible, signedOut, defaultReason(usage, eligible)),
          ...(account.noAutoMove ? { noAutoMove: true as const } : {}),
          ...(account.isDefault ? { isDefault: true as const } : {}),
          ...(isMainSignIn(account, listed) ? { mainSignIn: true as const } : {}),
          ...(account.runtime === 'claude-code' && folder !== null && isCreditsClaudeRoot(folder)
            ? { creditsFolder: true as const }
            : {}),
          ...(signedOut ? { signedOut: true as const } : {}),
        } satisfies RankedAccount,
      };
    });
  rows.sort((a, b) => {
    if (a.row.eligible !== b.row.eligible) return a.row.eligible ? -1 : 1;
    if (a.row.eligible) {
      // A person may still pick a signed-out account, so it is offered, after the rest.
      if (mayAutoPick(a.row) !== mayAutoPick(b.row)) return mayAutoPick(a.row) ? -1 : 1;
      const weekly = compareHeadroom(
        headroom(a.row.usage, 'seven_day'),
        headroom(b.row.usage, 'seven_day')
      );
      if (weekly !== 0) return weekly;
      const fiveHour = compareHeadroom(
        headroom(a.row.usage, 'five_hour'),
        headroom(b.row.usage, 'five_hour')
      );
      if (fiveHour !== 0) return fiveHour;
    }
    return a.order - b.order;
  });
  const accounts = rows.map((r) => r.row);
  return {
    accounts,
    recommendedId: accounts.find(mayAutoPick)?.id ?? null,
    advised: false,
  };
}

/**
 * Ask the advisor to rank the candidates and validate its answer.
 *
 * @returns The validated ranking, `null` when there is no advisor, or
 *   `'failed'` when it threw, timed out or answered something that is not a ranking.
 */
async function advisedRanking(
  ctx: AdvisorContext,
  project: ProjectRef | null
): Promise<AccountRanking | null | 'failed'> {
  if (!hasAccountAdvisor()) return null;
  const candidates: AccountCandidate[] = candidatesOf(ctx.runtime, project).map(
    ({ account, usage }) => ({
      id: account.id,
      label: account.label,
      color: account.color,
      usage: toExtensionAccountUsage(usage),
    })
  );
  const answer: AdvisorRanking | undefined = await callAdvisor('rank', candidates, ctx);
  if (answer === undefined) return 'failed';
  // Read the accounts after the answer, so a row is filled from what is true now.
  const byKey = new Map<string, Candidate>();
  for (const runtime of LEDGER_RUNTIMES) {
    // Only eligible accounts are known, so an ineligible id the advisor
    // returns anyway is dropped with the unknown ones.
    for (const candidate of candidatesOf(runtime, project)) {
      byKey.set(`${runtime}\u0000${candidate.account.id}`, candidate);
    }
  }
  const validated = validateAdvisorRanking(answer, {
    runtime: ctx.runtime,
    isKnown: (runtime, id) =>
      !(runtime === ctx.runtime && id === ctx.excludeAccountId) &&
      byKey.has(`${runtime}\u0000${id}`),
  });
  if (!validated) return 'failed';
  const accounts: RankedAccount[] = validated.accounts.flatMap((row) => {
    const candidate = byKey.get(`${row.runtime}\u0000${row.id}`);
    if (!candidate) return [];
    const { account, usage } = candidate;
    // The advisor ranks; it cannot make a limited account or an unavailable sign-in usable.
    const identityOk = identityAllowsAutoPick(account.runtime, signinRoot(account));
    const signedOut = seenSignedOut(account.runtime, signinRoot(account));
    const eligible = row.eligible && identityOk && usage.state !== 'limited';
    return {
      runtime: row.runtime,
      id: row.id,
      label: account.label,
      color: account.color,
      usage,
      eligible,
      reason:
        usage.state === 'limited'
          ? defaultReason(usage, false)
          : signinReason(identityOk, eligible, signedOut, row.reason),
      ...(row.badge ? { badge: row.badge } : {}),
      ...(account.noAutoMove ? { noAutoMove: true as const } : {}),
      ...(account.isDefault ? { isDefault: true as const } : {}),
      ...(signedOut ? { signedOut: true as const } : {}),
    };
  });
  // A recommendation the sign-in check took out of the running is not one.
  const recommended = accounts.find((a) => a.id === validated.recommendedId);
  const pulled = recommended !== undefined && !mayAutoPick(recommended);
  return {
    accounts,
    recommendedId: pulled ? (accounts.find(mayAutoPick)?.id ?? null) : validated.recommendedId,
    advised: true,
  };
}

/**
 * Rank the accounts a session may launch or continue on: the registered
 * advisor's ranking (validated: unknown ids dropped, hidden ids absent), else
 * core's default (see the module TSDoc and spec D9 "Ranking").
 *
 * @param ctx - What is being decided, and for which runtime.
 */
export async function rankAccounts(ctx: AdvisorContext): Promise<AccountRanking> {
  const project = await projectOfFolder(ctx.cwd);
  const advised = await advisedRanking(ctx, project);
  if (advised === null || advised === 'failed') return defaultRanking(ctx, project);
  return advised;
}

/**
 * The account ids of one runtime that may work in the project, in core's own
 * ranking order (weekly headroom, then 5-hour headroom, then registry order;
 * out-of-usage accounts after). What the launch ladder falls back through when
 * its automatic choice may not work in the project. Never asks the advisor, so
 * a launch never waits on an extension. Empty with no usage store.
 *
 * @param runtime - The runtime.
 * @param project - The launch's project, or null for no project.
 * @param config - Where the rules live: the ladder passes its own reader.
 */
export function launchFallbackOrder(
  runtime: string,
  project: ProjectRef | null,
  config: EligibilityConfigReader = configManager
): string[] {
  return coreRanking(runtime, project, config).map((row) => row.id);
}

/**
 * Core's own ranking of one runtime's accounts that may work in the project,
 * as full rows, in {@link launchFallbackOrder}'s order. Never asks the advisor.
 * What an automatic move picks from (a room seat whose account ran out), so
 * it never waits on an extension. Empty with no usage store.
 *
 * @param runtime - The runtime.
 * @param project - The folder's project, or null for no project.
 * @param config - Where the rules live.
 */
export function coreRanking(
  runtime: string,
  project: ProjectRef | null,
  config: EligibilityConfigReader = configManager
): RankedAccount[] {
  return defaultRanking(
    { purpose: 'launch', caller: 'person', cwd: '', runtime },
    project,
    config
  ).accounts.filter((row) => row.runtime === runtime);
}

/**
 * The accounts of one runtime that may NOT work in the folder's project, each
 * as a ranked row that is not eligible and says why ("Only for client-app").
 * For pickers that show such an account disabled rather than hiding it
 * (`GET /api/sessions/:id/continue-options`).
 *
 * @param ctx - The same context the ranking was asked with.
 */
export async function notAllowedAccounts(ctx: AdvisorContext): Promise<RankedAccount[]> {
  const store = getAccountUsageStore();
  if (!store || !isLedgerRuntime(ctx.runtime)) return [];
  const project = await projectOfFolder(ctx.cwd);
  return store
    .listAccounts(ctx.runtime)
    .filter((account) => account.routable && account.id !== ctx.excludeAccountId)
    .flatMap((account) => {
      const verdict = accountEligibility(configManager, account.runtime, account.id, project);
      if (verdict.eligible) return [];
      return {
        runtime: account.runtime,
        id: account.id,
        label: account.label,
        color: account.color,
        usage: store.usageOfAccount(account),
        eligible: false,
        reason: notAllowedReason(verdict, project),
        notAllowed: true,
      } satisfies RankedAccount;
    });
}

/**
 * The short line a picker shows beside an account that may not work here:
 * "Only for client-app", or "Not used in dorkos".
 *
 * @param verdict - Why the account may not work here.
 * @param project - The project, or null.
 */
export function notAllowedReason(verdict: Ineligible, project: ProjectRef | null): string {
  if (verdict.reason === 'project-allowlist') return `Not used in ${verdict.project.name}`;
  const names = verdict.allowedProjects.map((p) => p.name);
  if (names.length === 0) return NOT_USED_IN_ANY_PROJECT;
  return `Only for ${joinNames(names)}`;
}

/**
 * Whether an agent (`session_start`) or a relay message may launch a session on
 * the account it names. Refused first when the account may not work in the
 * folder's project, with the plain sentence. Then, with an advisor registered:
 * refused when the advisor fails, and otherwise allowed only when the advisor's
 * `launch` ranking marks the account eligible, it was not last seen signed out
 * (refused with its reason when not), and it is not the main sign-in unless the
 * person lets agents use it (`runtimes.agentsUseMainSignIn`). With no advisor registered: an
 * agent's pick follows {@link coreAgentLaunch}; a relay message's is refused.
 *
 * @param request - The account named, where, on which runtime, and by whom.
 */
export async function checkAccountLaunch(
  request: AccountLaunchRequest
): Promise<AccountLaunchDecision> {
  // The account rules first, before the advisor is asked: an account that may
  // not work in this project is refused with the plain sentence whatever the
  // advisor would say (spec `flow-multiproject` §8.4).
  const project = await projectOfFolder(request.cwd);
  const verdict = accountEligibility(configManager, request.runtime, request.accountId, project);
  if (!verdict.eligible) {
    return {
      allowed: false,
      reason: refusalFor(configManager, request.accountId, project, verdict).message,
    };
  }
  const advised = await advisedRanking(
    {
      purpose: 'launch',
      caller: request.caller,
      cwd: request.cwd,
      runtime: request.runtime,
    },
    project
  );
  if (advised === null) {
    // A relay payload can come from anyone outside (an A2A peer, a chat
    // bridge), so only an advisor the operator set up may let it pick.
    return request.caller === 'agent'
      ? coreAgentLaunch(request.runtime, request.accountId, project)
      : { allowed: false, reason: NO_ADVISOR_REASON };
  }
  if (advised === 'failed') return { allowed: false, reason: ADVISOR_FAILED_REASON };
  const row = advised.accounts.find(
    (a) => a.runtime === request.runtime && a.id === request.accountId
  );
  if (!row) return { allowed: false, reason: ACCOUNT_HIDDEN_REASON };
  // An agent or a relay message is not a person: a signed-out account is
  // refused with "Signed out", as any automatic pick skips it.
  if (!mayAutoPick(row)) return { allowed: false, reason: row.reason };
  // The advisor alone never puts this work on the main sign-in: it is kept for
  // the person's own work unless they let agents use it (Security, on #4988).
  if (namesMainSignIn(request.runtime, row) && !agentsUseMainSignIn()) {
    return { allowed: false, reason: MAIN_ACCOUNT_REASON };
  }
  return { allowed: true };
}

/** Whether the person lets agents use the main sign-in (`runtimes.agentsUseMainSignIn`). */
function agentsUseMainSignIn(): boolean {
  try {
    return configManager.get('runtimes')?.agentsUseMainSignIn === true;
  } catch {
    // Unreadable settings keep the main sign-in for the person.
    return false;
  }
}

/**
 * Whether a ranked account is the runtime's main sign-in: the main row, its
 * alias, or any row on Main's folder, judged by folder whatever its id
 * (DOR-3591 M1).
 *
 * @param runtime - The account's runtime.
 * @param row - The ranked account.
 */
function namesMainSignIn(
  runtime: string,
  row: Pick<RankedAccount, 'id' | 'isDefault' | 'mainSignIn' | 'usage'>
): boolean {
  if (row.isDefault === true || row.mainSignIn === true) return true;
  const listed = isLedgerRuntime(runtime)
    ? (getAccountUsageStore()?.listAccounts(runtime) ?? [])
    : [];
  const account = listed.find((a) => a.id === row.id && a.routable);
  return isMainSignIn(
    account ?? { id: row.id, isDefault: false, path: row.usage.path, canonicalPath: null },
    listed
  );
}

/**
 * Core's own answer to an agent naming an account when no advisor is
 * registered (DOR-5033; spec `claude-account-fleet` D5, as amended). Opt-in:
 * allowed only for an account a person let agents pick (its row's
 * `agentsMayPick`, Settings' "Agents may pick this account" switch), on top of
 * every refusal core's own automatic picks make. So it is refused when core does
 * not rank it for the project, when it is the main sign-in (`default`, its alias
 * row, or any row on Main's folder), DorkOS credits (by id, or a row on the
 * credits folder or a link to it), kept off agents by a person (`noAutoMove`),
 * or not one DorkOS may pick on its own now (out of usage, a sign-in that needs
 * a look, last seen signed out). Never asks an extension, so a mini app that is
 * off, broken or still loading cannot widen it.
 *
 * @param runtime - The session's runtime.
 * @param accountId - The account the agent named.
 * @param project - The folder's project (null for none), already allowed by the account rules.
 */
function coreAgentLaunch(
  runtime: string,
  accountId: string,
  project: ProjectRef | null
): AccountLaunchDecision {
  if (accountId === CREDITS_ACCOUNT_ID) return { allowed: false, reason: CREDITS_REASON };
  const row = coreRanking(runtime, project).find((a) => a.id === accountId);
  if (!row) return { allowed: false, reason: ACCOUNT_HIDDEN_REASON };
  const listed = isLedgerRuntime(runtime)
    ? (getAccountUsageStore()?.listAccounts(runtime) ?? [])
    : [];
  const account = listed.find((a) => a.id === accountId && a.routable);
  const folder = account ? signinRoot(account) : row.usage.path;
  // Stricter than an advisor's answer: with no advisor, never the main sign-in.
  if (namesMainSignIn(runtime, row)) return { allowed: false, reason: MAIN_ACCOUNT_REASON };
  if (runtime === 'claude-code' && folder !== null && isCreditsClaudeRoot(folder)) {
    return { allowed: false, reason: CREDITS_REASON };
  }
  if (account?.agentsMayPick !== true) return { allowed: false, reason: NOT_LET_REASON };
  if (row.noAutoMove === true) return { allowed: false, reason: KEPT_OFF_REASON };
  return mayAutoPick(row) ? { allowed: true } : { allowed: false, reason: row.reason };
}
