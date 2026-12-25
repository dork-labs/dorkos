/**
 * Which Claude accounts may work in which projects, as Settings and the flow
 * extension's settings use them (spec `flow-multiproject` §8.6). Every route
 * here is served by the capability mount; this file holds what they read.
 *
 * - `GET /api/runtimes/claude-code/account-eligibility?project=<folder>` —
 *   every account as the folder's project sees it. The capability mount
 *   serves it (`runtimes.account_eligibility`, DOR-4978), from
 *   {@link readAccountEligibility} here; it records nothing.
 * - `PUT /api/runtimes/claude-code/project-accounts`,
 *   `PUT .../accounts/:id/only-projects`, `PUT .../accounts/:id/no-auto-move` and
 *   `PUT .../accounts/:id/agents-may-pick` — the capability mount serves them
 *   (`services/core/runtime-doors/account-rules/account-rule-capabilities.ts`,
 *   DOR-4978), writing through `runtimes-account-rule-writes.ts`, which reads
 *   the project and the account list from here.
 * - `POST /api/runtimes/claude-code/project-accounts/without-credits` — keep
 *   DorkOS credits out of the project a session's folder is in: the "Don't use
 *   credits in this project" answer on a refused credits turn (ADR
 *   261001-000811). A project rule, so Settings shows it and can undo it. The
 *   capability mount serves it (`runtimes.keep_credits_out_of_project`,
 *   DOR-4978), writing through {@link keepCreditsOutOfProject} here.
 *
 * **Only a person writes.** Every write sits behind the person bar
 * (`assessPerson`), and no extension `ctx` member writes these rules, so
 * an extension's server half and any agent cannot widen where an account may
 * be used (invariant 9). The bar's residuals are the ones every person-bar
 * route has: with Require login off, a local caller that omits its
 * `X-DorkOS-Agent` header passes, and an approved extension's own browser code
 * shares the app's page and so passes in either posture. Each write records an
 * Activity entry naming who changed what. A write that widens where an account
 * may work waits for the owner to confirm it's them (DOR-4355); narrowing one
 * stays immediate.
 *
 * Every write goes through `account-eligibility-writes.ts`, which rewrites the
 * whole `runtimes.claudeCode` block: project roots contain dots, and a dotted
 * config key path would split them.
 *
 * @module routes/runtimes-account-eligibility
 */
import { IMPLICIT_ACCOUNT_ID } from '@dorkos/shared/account-usage';
import type {
  AccountEligibilityResponse,
  AccountEligibilityRow,
  ProjectRef,
} from '@dorkos/shared/project-schemas';
import { BoundaryError, validateBoundary } from '../lib/boundary.js';
import type { ActivityService } from '../services/record/activity/activity-service.js';
import { personActivityActor } from '../services/record/activity/activity-actor.js';
import { configManager } from '../services/core/config-manager.js';
import { logConfigWrite } from '../services/core/operator/config-write.js';
import { getAccountUsageStore } from '../services/core/usage/current-usage-store.js';
import {
  accountDisplayName,
  onlyProjectsOf,
  projectRefFor,
  readEligibilityRules,
  judgeEligibility,
} from '../services/core/usage/account-eligibility.js';
import { writeProjectAccounts } from '../services/core/usage/account-eligibility-writes.js';
import {
  describeClaudeCodeAccounts,
  resolveLaunchAccountRoot,
} from '../services/runtimes/claude-code/claude-config-dir.js';
import { checkClaudeLaunchAccount } from '../services/runtimes/claude-code/launch-account-check.js';
import { projectRegistry } from '../services/projects/project-registry.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import {
  setProjectCreditsWriter,
  type KeepCreditsOutcome,
} from '../services/core/runtime-doors/account-rules/project-credits-capability.js';

/**
 * The project a folder a person named belongs to: `'outside'` when the folder
 * (or its repository) is outside the directory boundary, null when it is in
 * no repository.
 */
export async function projectOfNamedFolder(folder: string): Promise<ProjectRef | null | 'outside'> {
  try {
    return await projectRegistry.resolveWithin(await validateBoundary(folder));
  } catch (err) {
    if (err instanceof BoundaryError) return 'outside';
    throw err;
  }
}

/**
 * The project of a folder an ungated reader named, recording nothing: the
 * registry's name when it knows the root, else the name it would give. For
 * `GET` routes any caller may reach, where recording would let an agent hold
 * names (DOR-2547).
 */
async function peekProjectOfNamedFolder(folder: string): Promise<ProjectRef | null | 'outside'> {
  try {
    const root = await projectRegistry.rootWithin(await validateBoundary(folder));
    return root === null || root === 'outside' ? root : projectRefFor(root);
  } catch (err) {
    if (err instanceof BoundaryError) return 'outside';
    throw err;
  }
}

/** The Claude accounts to list: registry order, Main last when it has no row. */
function listedAccounts(): {
  id: string;
  label: string | null;
  color: string;
  implicit: boolean;
}[] {
  const store = getAccountUsageStore();
  if (store) {
    return store
      .listAccounts('claude-code')
      .filter((account) => account.routable)
      .map(({ id, label, color, implicit }) => ({ id, label, color, implicit }));
  }
  // No usage store yet (early boot, a test): the registry rows and Main.
  const described = describeClaudeCodeAccounts();
  const rows = described.accounts
    .filter((row): row is typeof row & { id: string } => typeof row.id === 'string')
    .map((row) => ({ id: row.id, label: row.label, color: row.color, implicit: false }));
  return [
    ...rows,
    {
      id: IMPLICIT_ACCOUNT_ID,
      label: accountDisplayName(configManager, IMPLICIT_ACCOUNT_ID),
      color: described.defaultAccountResolvedColor ?? '#6b7280',
      implicit: true,
    },
  ];
}

/**
 * Every Claude account as a project's rules see it.
 *
 * @param project - The project, or null for a folder in no project.
 */
export function eligibilityFor(project: ProjectRef | null): AccountEligibilityResponse {
  const rules = readEligibilityRules(configManager.get('runtimes')?.claudeCode);
  const root = project?.root ?? null;
  const allow = root === null ? null : (rules.projectAllow.get(root) ?? null);
  const accounts: AccountEligibilityRow[] = listedAccounts().map((account) => {
    const verdict = judgeEligibility(rules, account.id, root);
    const allowedByProject = allow === null || allow.includes(account.id);
    const allowedByAccount = !(verdict.eligible === false && verdict.reason === 'only-projects');
    return {
      ...account,
      onlyProjects: onlyProjectsOf(configManager, account.id),
      allowedByAccount,
      allowedByProject,
      eligible: verdict.eligible,
    };
  });
  return { project, allow: allow === null ? null : [...allow], accounts };
}

/**
 * What a new chat in `folder` would run on with no account picked: the launch
 * ladder's own answer, with the folder's agent's account, the default and the
 * account rules all applied, or the sentence it would be refused with.
 *
 * @param folder - The folder the chat runs in, or undefined for none.
 * @param project - Its project, already resolved (null for none).
 */
async function launchFor(
  folder: string | undefined,
  project: ProjectRef | null
): Promise<AccountEligibilityResponse['launch']> {
  const launch = folder
    ? await checkClaudeLaunchAccount({ cwd: folder, project })
    : resolveLaunchAccountRoot({ project });
  return launch.ok
    ? { ok: true, accountId: launch.accountId, root: launch.root }
    : { ok: false, message: launch.error.message };
}

/**
 * Every Claude account as the project a folder belongs to sees it, and what a
 * new chat there would run on: the read behind `runtimes.account_eligibility`
 * (DOR-4978). Records nothing: a folder the registry does not know is named
 * the way the registry would name it.
 *
 * @param folder - Any folder, or undefined for a folder in no project.
 * @returns The answer, or `outside` for a folder outside the directory boundary.
 */
export async function readAccountEligibility(
  folder: string | undefined
): Promise<AccountEligibilityResponse | 'outside'> {
  const project = folder ? await peekProjectOfNamedFolder(folder) : null;
  if (project === 'outside') return 'outside';
  return { ...eligibilityFor(project), launch: await launchFor(folder, project) };
}

/** The Claude account ids a rule may name: every routable row, and Main. */
export function knownAccountIds(): Set<string> {
  return new Set([...listedAccounts().map((a) => a.id), IMPLICIT_ACCOUNT_ID]);
}

/**
 * The folder a session works in: the live binding's own, else the folder its
 * agent was recorded in. Null for a session the server does not know.
 */
async function folderOfSession(sessionId: string): Promise<string | null> {
  const runtime = await runtimeRegistry.resolveForSession(sessionId);
  const live = runtime.getSessionCwd?.(runtime.getInternalSessionId(sessionId) ?? sessionId);
  return live ?? (await runtimeRegistry.getSessionAgentPath(sessionId));
}

/**
 * Keep DorkOS credits out of the project a chat's folder is in: the write behind
 * `runtimes.keep_credits_out_of_project` (DOR-4978). The project's own list, or every account
 * it may use today, becomes its list: credits is never a listed account, so either list leaves
 * it out, and nothing that worked here before stops working. Recorded in the Activity feed as
 * the person's: only the person bar reaches it.
 *
 * @param sessionId - The chat whose turn credits refused.
 * @param activity - Where the change is recorded, if anywhere.
 */
async function keepCreditsOutOfProject(
  sessionId: string,
  activity: ActivityService | undefined
): Promise<KeepCreditsOutcome> {
  const folder = await folderOfSession(sessionId);
  if (folder === null) return { kind: 'no-chat' };
  const project = await projectOfNamedFolder(folder);
  if (project === 'outside') return { kind: 'outside' };
  if (project === null) return { kind: 'no-project' };
  const rules = readEligibilityRules(configManager.get('runtimes')?.claudeCode);
  const allow = [...(rules.projectAllow.get(project.root) ?? listedAccounts().map((a) => a.id))];
  const before = configManager.get('runtimes');
  writeProjectAccounts(configManager, project.root, allow);
  logConfigWrite(
    'the project-without-credits route',
    'runtimes',
    before,
    configManager.get('runtimes')
  );
  await activity?.emit({
    ...personActivityActor(),
    category: 'config',
    eventType: 'config.accounts_updated',
    resourceType: 'project',
    resourceId: project.root,
    resourceLabel: project.name,
    summary: `${project.name} no longer uses DorkOS credits`,
    linkPath: '/?settings=runtimes',
    metadata: { project: project.root, allow },
  });
  return {
    kind: 'kept',
    answer: { ...eligibilityFor(project), launch: await launchFor(folder, project) },
  };
}

/**
 * Hand keeping credits out of a chat's project to the capability mount
 * (`runtimes.keep_credits_out_of_project`, DOR-4978). The other account-rule
 * writes are wired beside it (`runtimes-account-rule-writes.ts`).
 *
 * @param activity - Where each change is recorded; absent in a test that does not watch it.
 */
export function wireAccountEligibilityWrites(activity: ActivityService | undefined): void {
  setProjectCreditsWriter((sessionId) => keepCreditsOutOfProject(sessionId, activity));
}
