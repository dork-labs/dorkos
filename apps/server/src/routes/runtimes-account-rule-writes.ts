/**
 * The account-rule writes behind the capability mount's `runtimes.set_project_accounts`,
 * `runtimes.set_account_only_projects`, `runtimes.set_account_no_auto_move` and
 * `runtimes.set_account_agents_may_pick` (DOR-4978, once hand routes beside
 * `runtimes-account-eligibility.ts`): what each would change, and the change itself.
 *
 * Only the mount's person bar reaches these, so each change is recorded as the person's
 * (`personActivityActor`), and the automatic-move switch's permission-history line names them
 * the way every permission write does (`writerForPosture`). Each write reads the rule again
 * before it writes: a change judged as narrowing that would widen by now comes back `changed`
 * (Security S5 on DOR-4355 M3).
 *
 * Every write goes through `account-eligibility-writes.ts`, which rewrites the whole
 * `runtimes.claudeCode` block: project roots contain dots, and a dotted config key path would
 * split them.
 *
 * @module routes/runtimes-account-rule-writes
 */
import { readClaudeAccountSettings } from '@dorkos/shared/config-schema';
import { KEPT_FROM_AUTO_MOVES } from '@dorkos/shared/permissions';
import type { ProjectRef } from '@dorkos/shared/project-schemas';
import type { ActivityService } from '../services/record/activity/activity-service.js';
import { personActivityActor } from '../services/record/activity/activity-actor.js';
import { configManager } from '../services/core/config-manager.js';
import { logConfigWrite } from '../services/core/operator/config-write.js';
import { recordPermissionChange } from '../services/core/permissions/index.js';
import { configAutoMoveFlagPort } from '../services/core/permissions/kept-from-auto-moves.js';
import {
  accountDisplayName,
  joinNames,
  NOT_USED_IN_ANY_PROJECT,
  onlyProjectsOf,
  readEligibilityRules,
} from '../services/core/usage/account-eligibility.js';
import {
  writeAgentsMayPick,
  writeNoAutoMove,
  writeOnlyProjects,
  writeProjectAccounts,
} from '../services/core/usage/account-eligibility-writes.js';
import type { AccountRuleWrites } from '../services/core/runtime-doors/account-rules/account-rule-capabilities.js';
import { writerForPosture } from './permissions.js';
import {
  eligibilityFor,
  knownAccountIds,
  projectOfNamedFolder,
} from './runtimes-account-eligibility.js';

/** A project's allow list as stored now, or null for none. */
function projectAllowOf(root: string): readonly string[] | null {
  return (
    readEligibilityRules(configManager.get('runtimes')?.claudeCode).projectAllow.get(root) ?? null
  );
}

/** Whether an allow list lets the project use an account its list leaves out now. */
function widensProject(root: string, allow: readonly string[] | null): boolean {
  const current = projectAllowOf(root);
  return current !== null && (allow === null || allow.some((id) => !current.includes(id)));
}

/** An account's project roots as stored now, or null for any project. */
function onlyRootsOf(accountId: string): string[] | null {
  return onlyProjectsOf(configManager, accountId)?.map((p) => p.root) ?? null;
}

/** Whether a project list lets the account work in a project its list leaves out now. */
function widensAccount(accountId: string, roots: readonly string[] | null): boolean {
  const current = onlyRootsOf(accountId);
  return current !== null && (roots === null || roots.some((r) => !current.includes(r)));
}

/** A registered account's agents-may-pick flag, or `gone` for none (Main standing alone). */
function agentsMayPickFlag(accountId: string): boolean | 'gone' {
  const runtimes = configManager.get('runtimes') as { claudeCode?: unknown } | undefined;
  const row = readClaudeAccountSettings(runtimes?.claudeCode).accounts.find(
    (a) => a.id === accountId
  );
  return row === undefined ? 'gone' : row.agentsMayPick === true;
}

/** Write one `runtimes` change and log it, as each hand route did. */
function logged(route: string, write: () => boolean | void): boolean {
  const before = configManager.get('runtimes');
  const wrote = write() !== false;
  if (wrote) logConfigWrite(route, 'runtimes', before, configManager.get('runtimes'));
  return wrote;
}

/**
 * The account-rule writes, recording each change in `activity`.
 *
 * @param activity - Where each change is recorded; absent in a test that does not watch it.
 */
export function accountRuleWrites(activity: ActivityService | undefined): AccountRuleWrites {
  return {
    accountName: (accountId) => accountDisplayName(configManager, accountId),

    planProjectAccounts: async (folder, allow) => {
      const project = await projectOfNamedFolder(folder);
      if (project === 'outside') return { kind: 'outside' };
      if (project === null) return { kind: 'no-project' };
      if (allow !== null) {
        const known = knownAccountIds();
        const unknown = allow.filter((id) => !known.has(id));
        if (unknown.length > 0) return { kind: 'unknown', unknown };
      }
      return { kind: 'ok', project, widens: widensProject(project.root, allow) };
    },

    writeProjectAccounts: async (project: ProjectRef, allow, judgeAgain) => {
      if (judgeAgain && widensProject(project.root, allow)) return { kind: 'changed' };
      const list = allow === null ? null : [...allow];
      logged('the project-accounts route', () =>
        writeProjectAccounts(configManager, project.root, list)
      );
      const names = list?.map((id) => accountDisplayName(configManager, id)) ?? [];
      await activity?.emit({
        ...personActivityActor(),
        category: 'config',
        eventType: 'config.accounts_updated',
        resourceType: 'project',
        resourceId: project.root,
        resourceLabel: project.name,
        summary:
          list === null
            ? `${project.name} may use every account again`
            : names.length === 0
              ? `${project.name} may use no account`
              : `${project.name} may use only ${joinNames(names)}`,
        linkPath: '/?settings=runtimes',
        metadata: { project: project.root, allow: list },
      });
      return { kind: 'written', answer: eligibilityFor(project) };
    },

    planOnlyProjects: async (accountId, projects) => {
      if (!knownAccountIds().has(accountId)) return { kind: 'no-account' };
      if (projects === null)
        return { kind: 'ok', roots: null, widens: widensAccount(accountId, null) };
      const roots: string[] = [];
      // A project the rule already names is kept as it is, even when its folder is gone right
      // now (a drive may be unplugged): saving the dialog must never drop it, or refuse the
      // whole save over it.
      const kept = new Set(onlyRootsOf(accountId) ?? []);
      for (const folder of projects) {
        if (kept.has(folder)) {
          roots.push(folder);
          continue;
        }
        const project = await projectOfNamedFolder(folder);
        if (project === 'outside' || project === null) return { kind: 'not-a-project' };
        roots.push(project.root);
      }
      return { kind: 'ok', roots, widens: widensAccount(accountId, roots) };
    },

    writeOnlyProjects: async (accountId, roots, judgeAgain) => {
      if (judgeAgain && widensAccount(accountId, roots)) return { kind: 'changed' };
      const next = roots === null ? null : [...roots];
      const wrote = logged('the only-projects route', () =>
        writeOnlyProjects(configManager, accountId, next)
      );
      if (!wrote) return { kind: 'no-account' };
      const onlyProjects = onlyProjectsOf(configManager, accountId);
      const name = accountDisplayName(configManager, accountId);
      await activity?.emit({
        ...personActivityActor(),
        category: 'config',
        eventType: 'config.accounts_updated',
        resourceType: 'account',
        resourceId: accountId,
        resourceLabel: name,
        summary:
          onlyProjects === null
            ? `${name} may work in any project again`
            : onlyProjects.length === 0
              ? `${name} is now ${NOT_USED_IN_ANY_PROJECT.toLowerCase()}`
              : `${name} is now only for ${joinNames(onlyProjects.map((p) => p.name))}`,
        linkPath: '/?settings=runtimes',
        metadata: { account: accountId, onlyProjects: next },
      });
      return { kind: 'written', answer: { onlyProjects } };
    },

    noAutoMoveFlag: (accountId) => configAutoMoveFlagPort(configManager).flagOf(accountId),

    writeNoAutoMove: async (accountId, noAutoMove, judgeAgain, signedInAs) => {
      // Read again: a confirmation can come after the flag moved.
      const prior = configAutoMoveFlagPort(configManager).flagOf(accountId);
      if (prior === 'gone') return { kind: 'no-account' };
      // Turning moves back on was free only while they were on (Security S5 on DOR-4355 M3).
      if (judgeAgain && !noAutoMove && prior !== null) return { kind: 'changed' };
      const wrote = logged('the no-auto-move route', () =>
        writeNoAutoMove(configManager, accountId, noAutoMove)
      );
      if (!wrote) return { kind: 'no-account' };
      const after = noAutoMove ? KEPT_FROM_AUTO_MOVES : null;
      if (after !== prior) {
        // The person bar passed, so this is a person: the history names them the way every
        // permission write does (the signed-in account under login, else this computer's
        // person), and its Undo flips the flag back.
        await recordPermissionChange(activity, {
          changes: [
            {
              target: { kind: 'default' },
              key: {
                kind: 'account',
                accountId,
                accountName: accountDisplayName(configManager, accountId),
              },
              before: prior,
              after,
            },
          ],
          surface: 'settings',
          writer:
            signedInAs === undefined
              ? writerForPosture('local-trust', undefined)
              : writerForPosture('signed-in-operator', { userId: signedInAs }),
        });
      }
      return { kind: 'written', answer: { noAutoMove } };
    },

    agentsMayPickFlag,

    writeAgentsMayPick: async (accountId, agentsMayPick, judgeAgain) => {
      // Read again: a confirmation can come after the flag moved.
      const prior = agentsMayPickFlag(accountId);
      if (prior === 'gone') return { kind: 'no-account' };
      // Opening was free only while it was already open (Security S5 on DOR-4355 M3).
      if (judgeAgain && agentsMayPick && !prior) return { kind: 'changed' };
      const wrote = logged('the agents-may-pick route', () =>
        writeAgentsMayPick(configManager, accountId, agentsMayPick)
      );
      if (!wrote) return { kind: 'no-account' };
      if (prior !== agentsMayPick) {
        const name = accountDisplayName(configManager, accountId);
        await activity?.emit({
          ...personActivityActor(),
          category: 'config',
          eventType: 'config.accounts_updated',
          resourceType: 'account',
          resourceId: accountId,
          resourceLabel: name,
          summary: agentsMayPick
            ? `Agents may now pick ${name} by name`
            : `Agents may no longer pick ${name} by name`,
          linkPath: '/?settings=runtimes',
          metadata: { account: accountId, agentsMayPick },
        });
      }
      return { kind: 'written', answer: { agentsMayPick } };
    },
  };
}
