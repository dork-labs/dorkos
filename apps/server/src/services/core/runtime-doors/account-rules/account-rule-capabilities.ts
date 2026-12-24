/**
 * Which Claude accounts work in which projects, as the capabilities the mount serves (DOR-4978,
 * once hand routes beside `routes/runtimes-account-eligibility.ts`):
 *
 * - `runtimes.set_project_accounts`: `PUT /api/runtimes/claude-code/project-accounts`, set or
 *   remove one project's allow list;
 * - `runtimes.set_account_only_projects`: `PUT .../accounts/{id}/only-projects`, keep one account
 *   (Main is `default`) to a list of projects, or free it;
 * - `runtimes.set_account_no_auto_move`: `PUT .../accounts/{id}/no-auto-move`, keep room agents
 *   off one registered account when DorkOS moves them on its own, or let them back;
 * - `runtimes.set_account_agents_may_pick`: `PUT .../accounts/{id}/agents-may-pick`, let agents
 *   start chats on one registered account by naming it, or refuse them (DOR-5033).
 *
 * **Only a person writes** (`http.callerBar: 'person'`, the person bar and words the hand routes
 * ran), on the REST path and on `/invoke`, before the input is read, so no agent and no program
 * widens where an account may be used (invariant 9). No MCP surface.
 *
 * **A widening waits for "Confirm it's you"** (`http.stepUp`, kind `setting`:
 * `runFrontDoorWrite`, the helper the hand routes' `holdAccountWidening` called, DOR-4355), with
 * the same step-up kind, subject and sheet sentence: a project let use more accounts, an account
 * let work in more projects, agents let move to an account on their own again, or agents let
 * pick one. Narrowing runs at once, and is judged again where it writes (Security S5 on DOR-4355
 * M3): one that would widen by then is refused `412`. With no owner yet, the helper runs a
 * widening at once, as the hand routes did.
 *
 * The writes run on the computer side and are wired in by the composition layer
 * ({@link setAccountRuleWrites}), so this front-door module never imports runtime code.
 *
 * @module services/core/runtime-doors/account-rules/account-rule-capabilities
 */
import { z } from 'zod';
import type { HttpSurface } from '@dorkos/shared/capabilities';
import {
  AccountEligibilityResponseSchema,
  AgentsMayPickSchema,
  NoAutoMoveSchema,
  OnlyProjectsRequestSchema,
  OnlyProjectsResponseSchema,
  ProjectAccountsRequestSchema,
  type AccountEligibilityResponse,
  type AgentsMayPick,
  type NoAutoMove,
  type OnlyProjectsResponse,
  type ProjectRef,
} from '@dorkos/shared/project-schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDefinition,
  type CapabilityDeps,
} from '../../capabilities/capability-definition.js';
import { RUNTIME_READ_SENTENCES } from '../runtime-read-refusals.js';
import {
  ACCOUNT_RULES_BAR,
  ACCOUNT_RULE_SENTENCES as S,
  AGENTS_MAY_PICK_BAR,
  NO_AUTO_MOVE_BAR,
} from './account-rule-words.js';

/** What a project allow list comes to before anything is written. */
export type ProjectAccountsPlan =
  | { readonly kind: 'outside' }
  | { readonly kind: 'no-project' }
  | { readonly kind: 'unknown'; readonly unknown: readonly string[] }
  | { readonly kind: 'ok'; readonly project: ProjectRef; readonly widens: boolean };

/** What an account's project list comes to before anything is written. */
export type OnlyProjectsPlan =
  | { readonly kind: 'no-account' }
  | { readonly kind: 'not-a-project' }
  | { readonly kind: 'ok'; readonly roots: readonly string[] | null; readonly widens: boolean };

/** What one write came to. `changed`: judged as narrowing, it would widen by now. */
export type AccountRuleWritten<T> =
  | { readonly kind: 'written'; readonly answer: T }
  | { readonly kind: 'changed' }
  | { readonly kind: 'no-account' };

/**
 * The account-rule reads and writes, as the running server does them. Each write records its
 * Activity entry (no-auto-move its permission-history line) as the person's: only the person bar
 * reaches it. `judgeAgain` asks the write to refuse with `changed` when it would widen now. A
 * failure throws.
 */
export interface AccountRuleWrites {
  /** Resolve a project folder and judge an allow list for it. */
  readonly planProjectAccounts: (
    folder: string,
    allow: readonly string[] | null
  ) => Promise<ProjectAccountsPlan>;
  /** Write a project's allow list; the answer is the project's eligibility after it. */
  readonly writeProjectAccounts: (
    project: ProjectRef,
    allow: readonly string[] | null,
    judgeAgain: boolean
  ) => Promise<AccountRuleWritten<AccountEligibilityResponse>>;
  /** Resolve an account's project folders and judge the list. */
  readonly planOnlyProjects: (
    accountId: string,
    projects: readonly string[] | null
  ) => Promise<OnlyProjectsPlan>;
  /** Write an account's project roots. */
  readonly writeOnlyProjects: (
    accountId: string,
    roots: readonly string[] | null,
    judgeAgain: boolean
  ) => Promise<AccountRuleWritten<OnlyProjectsResponse>>;
  /** A registered account's automatic-move flag, as the permission history names it, or `gone`. */
  readonly noAutoMoveFlag: (accountId: string) => string | null | 'gone';
  /**
   * Write the automatic-move flag, recorded in the permission history as the person: the
   * signed-in account when the surface verified one (`signedInAs`), else this computer's person.
   */
  readonly writeNoAutoMove: (
    accountId: string,
    noAutoMove: boolean,
    judgeAgain: boolean,
    signedInAs: string | undefined
  ) => Promise<AccountRuleWritten<NoAutoMove>>;
  /** A registered account's agents-may-pick flag, or `gone`. */
  readonly agentsMayPickFlag: (accountId: string) => boolean | 'gone';
  /** Write the agents-may-pick flag. */
  readonly writeAgentsMayPick: (
    accountId: string,
    agentsMayPick: boolean,
    judgeAgain: boolean
  ) => Promise<AccountRuleWritten<AgentsMayPick>>;
  /** The name a person sees for an account. */
  readonly accountName: (accountId: string) => string;
}

/** Set by the running server; absent, the writes say the runtimes are still starting. */
let writes: AccountRuleWrites | undefined;

/**
 * Teach the account-rule writes where to write.
 *
 * @param next - The writes; `undefined` leaves them answering that they are not ready.
 */
export function setAccountRuleWrites(next: AccountRuleWrites | undefined): void {
  writes = next;
}

/** Refuse with one of the fixed sentences (`account-rule-words.ts`), with its own fields. */
function refuse(code: string, error: string, fields: Record<string, unknown> = {}): never {
  throw new CapabilityToolError({ code, error, ...fields });
}

/** The writes, once the running server has handed them over. */
function wired(): AccountRuleWrites {
  if (!writes) refuse('RUNTIMES_UNAVAILABLE', RUNTIME_READ_SENTENCES.notReady);
  return writes;
}

/**
 * Run one read or write; anything but a fixed refusal is logged as the hand route logged it and
 * answered with the hand route's fixed sentence.
 */
async function guarded<T>(
  deps: CapabilityDeps,
  failure: string,
  log: string,
  run: () => Promise<T> | T
): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof CapabilityToolError) throw err;
    deps.logger.error(log, { err: String(err) });
    refuse('ACCOUNT_RULES_FAILED', failure);
  }
}

/** The plan's refusal, or the project it names. */
function projectOf(plan: ProjectAccountsPlan): { project: ProjectRef; widens: boolean } {
  if (plan.kind === 'outside') refuse('OUTSIDE_FOLDER', RUNTIME_READ_SENTENCES.outsideFolder);
  if (plan.kind === 'no-project') refuse('ACCOUNT_RULES_NO_PROJECT', S.noProject);
  if (plan.kind === 'unknown') {
    refuse('ACCOUNT_RULES_UNKNOWN_ACCOUNTS', S.unknownAccounts, { unknown: [...plan.unknown] });
  }
  return plan;
}

/** The plan's refusal, or the roots it names. */
function rootsOf(
  plan: OnlyProjectsPlan,
  accountId: string
): Extract<OnlyProjectsPlan, { kind: 'ok' }> {
  if (plan.kind === 'no-account') refuse('ACCOUNT_RULES_NO_ACCOUNT', S.noAccount, { accountId });
  if (plan.kind === 'not-a-project') refuse('ACCOUNT_RULES_NOT_A_PROJECT', S.notAProject);
  return plan;
}

/** A write's answer, or its refusal. */
function answerOf<T>(
  written: AccountRuleWritten<T>,
  accountId: string,
  noAccount: string = S.noAccount
): T {
  if (written.kind === 'changed') refuse('ACCOUNT_RULES_CHANGED', S.changed);
  if (written.kind === 'no-account') refuse('ACCOUNT_RULES_NO_ACCOUNT', noAccount, { accountId });
  return written.answer;
}

/** Why these writes have no permission area: no agent can call them. */
const AREA_NOTE = 'a person’s own account rules in Settings → Runtimes; agents are refused';

/** The bar and the hold every one of these writes declares, with its own person-bar copy. */
const personWrite = (personCopy: typeof ACCOUNT_RULES_BAR) =>
  ({
    audience: 'person',
    callerBar: 'person',
    personCopy,
    stepUp: { kind: 'setting', subject: 'where each Claude account may be used' },
  }) as const satisfies Partial<HttpSurface>;

/** The account a `{id}` route names. */
const ACCOUNT_ID = z
  .string()
  .min(1)
  .max(200)
  .describe('The Claude account’s id; `default` is Main.');

const BAR_403 = {
  description: '`person_only`: an agent, or with login on, a caller not signed in.',
};
const CHANGED_412 = {
  description: '`precondition_failed`: the rule changed so this would widen it now; try again.',
};
const FAILED_500 = { description: '`internal_error`: the change could not be saved.' };

/** What the log says when each write fails, as the hand routes logged it. */
const PROJECT_LOG = '[Runtimes] could not save a project account list';
const ONLY_PROJECTS_LOG = '[Runtimes] could not save an account project list';
const NO_AUTO_MOVE_LOG = '[Runtimes] could not save an account automatic-move flag';
const AGENTS_MAY_PICK_LOG = '[Runtimes] could not save an account agents-may-pick flag';

/** `runtimes.set_project_accounts`: choose which Claude accounts a project may use. */
const setProjectAccountsCapability = defineCapability({
  id: 'runtimes.set_project_accounts',
  title: 'Choose which Claude accounts a project may use',
  description:
    'Sets the project’s allow list, or removes it with `allow: null` (every account again), and ' +
    'answers with the project’s new eligibility. Letting a project use more accounts waits for ' +
    'the owner to confirm it’s them (`428`); narrowing it answers at once. An unknown account ' +
    'id is refused `400` with the ids in `unknown`. Recorded in Activity. A person’s only.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: ProjectAccountsRequestSchema,
  output: AccountEligibilityResponseSchema,
  httpErrors: {
    400: { description: '`invalid_request`: the body, or an unknown account (ids in `unknown`).' },
    403: { description: `${BAR_403.description} \`outside_boundary\`: the folder is outside.` },
    404: { description: '`not_found`: the folder is in no project (a git repository).' },
    412: CHANGED_412,
    500: FAILED_500,
  },
  surfaces: {
    http: {
      method: 'put',
      path: '/api/runtimes/claude-code/project-accounts',
      ...personWrite(ACCOUNT_RULES_BAR),
      inputRefusal: {
        detail: 'Send the project folder as `project` and the account ids as `allow` (or null).',
        issues: true,
      },
    },
  },
  stepUpHold: {
    action: 'accounts.eligibility',
    when: async ({ project, allow }, deps) => {
      const plan = await guarded(deps, S.projectAccountsFailed, PROJECT_LOG, () =>
        wired().planProjectAccounts(project, allow)
      );
      return plan.kind === 'ok' && plan.widens;
    },
    statement: async (deps, { project, allow }) => {
      const plan = await guarded(deps, S.projectAccountsFailed, PROJECT_LOG, () =>
        wired().planProjectAccounts(project, allow)
      );
      const { project: ref } = projectOf(plan);
      return {
        target: `project:${ref.root}`,
        input: { project: ref.root, allow },
        reason: `Let more Claude accounts work in ${ref.name}.`,
      };
    },
  },
  invoke: async (deps, { project, allow }, context) =>
    guarded(deps, S.projectAccountsFailed, PROJECT_LOG, async () => {
      const { project: ref } = projectOf(await wired().planProjectAccounts(project, allow));
      return answerOf(
        await wired().writeProjectAccounts(ref, allow, !context.personConfirmedIt),
        ''
      );
    }),
});

/** `runtimes.set_account_only_projects`: keep a Claude account to some projects. */
const setAccountOnlyProjectsCapability = defineCapability({
  id: 'runtimes.set_account_only_projects',
  title: 'Keep a Claude account to some projects',
  description:
    'Sets the projects one account may work in (`default` is Main), or frees it with ' +
    '`projects: null`. An account kept to projects never works in a folder that is in no ' +
    'project. Letting it work in more projects waits for the owner to confirm it’s them ' +
    '(`428`); narrowing answers at once. Recorded in Activity. A person’s only.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: OnlyProjectsRequestSchema.extend({ id: ACCOUNT_ID }),
  output: OnlyProjectsResponseSchema,
  httpErrors: {
    400: { description: '`invalid_request`: the body, or a folder that is not a project.' },
    403: BAR_403,
    404: { description: '`not_found`: no such account (its id in `accountId`).' },
    412: CHANGED_412,
    500: FAILED_500,
  },
  surfaces: {
    http: {
      method: 'put',
      path: '/api/runtimes/claude-code/accounts/{id}/only-projects',
      ...personWrite(ACCOUNT_RULES_BAR),
      inputRefusal: {
        detail: 'Send the project folders as `projects` (or null for any project).',
        issues: true,
      },
    },
  },
  stepUpHold: {
    action: 'accounts.eligibility',
    when: async ({ id, projects }, deps) => {
      const plan = await guarded(deps, S.onlyProjectsFailed, ONLY_PROJECTS_LOG, () =>
        wired().planOnlyProjects(id, projects)
      );
      return plan.kind === 'ok' && plan.widens;
    },
    statement: async (deps, { id, projects }) => {
      const plan = await guarded(deps, S.onlyProjectsFailed, ONLY_PROJECTS_LOG, () =>
        wired().planOnlyProjects(id, projects)
      );
      const { roots } = rootsOf(plan, id);
      return {
        target: `claude-account:${id}`,
        input: { account: id, projects: roots },
        reason: `Let ${wired().accountName(id)} work in more projects.`,
      };
    },
  },
  invoke: async (deps, { id, projects }, context) =>
    guarded(deps, S.onlyProjectsFailed, ONLY_PROJECTS_LOG, async () => {
      const { roots } = rootsOf(await wired().planOnlyProjects(id, projects), id);
      return answerOf(await wired().writeOnlyProjects(id, roots, !context.personConfirmedIt), id);
    }),
});

/** `runtimes.set_account_no_auto_move`: keep room agents off an account in automatic moves. */
const setAccountNoAutoMoveCapability = defineCapability({
  id: 'runtimes.set_account_no_auto_move',
  title: 'Keep room agents off a Claude account in automatic moves',
  description:
    'With `noAutoMove: true`, DorkOS never moves a room agent whose account ran out to this ' +
    'registered account on its own; a person may still move one there. `false` lets it be ' +
    'picked again, and waits for the owner to confirm it’s them (`428`). Recorded in the ' +
    'permission history with an Undo. Main (`default`) has no registry row, so it answers ' +
    '`404`. A person’s only.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: NoAutoMoveSchema.extend({ id: ACCOUNT_ID }),
  output: NoAutoMoveSchema,
  httpErrors: {
    403: BAR_403,
    404: { description: '`not_found`: no such registered account (its id in `accountId`).' },
    412: CHANGED_412,
    500: FAILED_500,
  },
  surfaces: {
    http: {
      method: 'put',
      path: '/api/runtimes/claude-code/accounts/{id}/no-auto-move',
      ...personWrite(NO_AUTO_MOVE_BAR),
      inputRefusal: { detail: 'Send `noAutoMove` as true or false.', issues: true },
    },
  },
  stepUpHold: {
    action: 'accounts.eligibility',
    // Letting agents move here on their own again widens where they run.
    when: ({ id, noAutoMove }, deps) =>
      guarded(deps, S.noAutoMoveFailed, NO_AUTO_MOVE_LOG, () => {
        const flag = wired().noAutoMoveFlag(id);
        return !noAutoMove && flag !== null && flag !== 'gone';
      }),
    statement: (_deps, { id, noAutoMove }) => ({
      target: `claude-account:${id}`,
      input: { account: id, noAutoMove },
      reason: `Let agents move to ${wired().accountName(id)} on their own.`,
    }),
  },
  invoke: async (deps, { id, noAutoMove }, context) =>
    guarded(deps, S.noAutoMoveFailed, NO_AUTO_MOVE_LOG, async () => {
      // Only a registered row carries the flag: Main with no row of its own is not one.
      if (wired().noAutoMoveFlag(id) === 'gone') {
        refuse('ACCOUNT_RULES_NO_ACCOUNT', S.noAccount, { accountId: id });
      }
      const written = await wired().writeNoAutoMove(
        id,
        noAutoMove,
        !context.personConfirmedIt,
        context.userId
      );
      return answerOf(written, id);
    }),
});

/** `runtimes.set_account_agents_may_pick`: let agents pick a Claude account by name. */
const setAccountAgentsMayPickCapability = defineCapability({
  id: 'runtimes.set_account_agents_may_pick',
  title: 'Let agents pick a Claude account by name',
  description:
    'With `agentsMayPick: true`, an agent may start a chat on this registered account by ' +
    'naming it while no account advisor (Flow) is set up; `false` refuses it again. Opening ' +
    'an account waits for the owner to confirm it’s them (`428`); closing it is immediate. ' +
    'Recorded in Activity. Main (`default`) has no registry row, so it answers `404`. A ' +
    'person’s only.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: AgentsMayPickSchema.extend({ id: ACCOUNT_ID }),
  output: AgentsMayPickSchema,
  httpErrors: {
    403: BAR_403,
    404: { description: '`not_found`: no such registered account (its id in `accountId`).' },
    412: CHANGED_412,
    500: FAILED_500,
  },
  surfaces: {
    http: {
      method: 'put',
      path: '/api/runtimes/claude-code/accounts/{id}/agents-may-pick',
      ...personWrite(AGENTS_MAY_PICK_BAR),
      inputRefusal: { detail: 'Send `agentsMayPick` as true or false.', issues: true },
    },
  },
  stepUpHold: {
    action: 'accounts.eligibility',
    when: ({ id, agentsMayPick }, deps) =>
      guarded(
        deps,
        S.agentsMayPickFailed,
        AGENTS_MAY_PICK_LOG,
        () => agentsMayPick && wired().agentsMayPickFlag(id) === false
      ),
    statement: (_deps, { id, agentsMayPick }) => ({
      target: `claude-account:${id}`,
      input: { account: id, agentsMayPick },
      reason: `Let agents pick ${wired().accountName(id)} by name.`,
    }),
  },
  invoke: async (deps, { id, agentsMayPick }, context) =>
    guarded(deps, S.agentsMayPickFailed, AGENTS_MAY_PICK_LOG, async () => {
      if (wired().agentsMayPickFlag(id) === 'gone') {
        refuse('ACCOUNT_RULES_NO_ACCOUNT', S.noPickableAccount, { accountId: id });
      }
      const written = await wired().writeAgentsMayPick(
        id,
        agentsMayPick,
        !context.personConfirmedIt
      );
      return answerOf(written, id, S.noPickableAccount);
    }),
});

/** The account-rule writes, served on the runtimes domain (`runtime-read-capabilities.ts`). */
export const accountRuleCapabilities: readonly CapabilityDefinition[] = [
  setProjectAccountsCapability,
  setAccountOnlyProjectsCapability,
  setAccountNoAutoMoveCapability,
  setAccountAgentsMayPickCapability,
];
