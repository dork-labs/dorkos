/**
 * The port the account-rule capabilities write through (`account-rule-capabilities.ts`), and the
 * small helpers they share: the running server hands the writes over at boot
 * ({@link setAccountRuleWrites}, `routes/runtimes.ts`), so the front-door module never imports
 * runtime code, and each refusal is one of the fixed sentences in `account-rule-words.ts`.
 *
 * @module services/core/runtime-doors/account-rules/account-rule-port
 */
import type {
  AccountEligibilityResponse,
  AgentsMayPick,
  NoAutoMove,
  OnlyProjectsResponse,
  ProjectRef,
} from '@dorkos/shared/project-schemas';

import {
  CapabilityToolError,
  sealHeldState,
  type CapabilityDeps,
} from '../../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../capabilities/registry.js';
import { RUNTIME_READ_SENTENCES } from '../runtime-read-refusals.js';
import { ACCOUNT_RULE_SENTENCES as S } from './account-rule-words.js';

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
export function refuse(code: string, error: string, fields: Record<string, unknown> = {}): never {
  throw new CapabilityToolError({ code, error, ...fields });
}

/** The writes, once the running server has handed them over. */
export function wired(): AccountRuleWrites {
  if (!writes) refuse('RUNTIMES_UNAVAILABLE', RUNTIME_READ_SENTENCES.notReady);
  return writes;
}

/**
 * Run one read or write; anything but a fixed refusal is logged as the hand route logged it and
 * answered with the hand route's fixed sentence.
 */
export async function guarded<T>(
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
export function projectOf(plan: ProjectAccountsPlan): { project: ProjectRef; widens: boolean } {
  if (plan.kind === 'outside') refuse('OUTSIDE_FOLDER', RUNTIME_READ_SENTENCES.outsideFolder);
  if (plan.kind === 'no-project') refuse('ACCOUNT_RULES_NO_PROJECT', S.noProject);
  if (plan.kind === 'unknown') {
    refuse('ACCOUNT_RULES_UNKNOWN_ACCOUNTS', S.unknownAccounts, { unknown: [...plan.unknown] });
  }
  return plan;
}

/** The plan's refusal, or the roots it names. */
export function rootsOf(
  plan: OnlyProjectsPlan,
  accountId: string
): Extract<OnlyProjectsPlan, { kind: 'ok' }> {
  if (plan.kind === 'no-account') refuse('ACCOUNT_RULES_NO_ACCOUNT', S.noAccount, { accountId });
  if (plan.kind === 'not-a-project') refuse('ACCOUNT_RULES_NOT_A_PROJECT', S.notAProject);
  return plan;
}

/** A write's answer, or its refusal. */
export function answerOf<T>(
  written: AccountRuleWritten<T>,
  accountId: string,
  noAccount: string = S.noAccount
): T {
  if (written.kind === 'changed') refuse('ACCOUNT_RULES_CHANGED', S.changed);
  if (written.kind === 'no-account') refuse('ACCOUNT_RULES_NO_ACCOUNT', noAccount, { accountId });
  return written.answer;
}

/** The project roots a held widening was shown, as its statement's `heldState` binds them. */
export function rootsHeld(roots: readonly string[] | null): string {
  return JSON.stringify(roots);
}

/**
 * Refuse a confirmed widening whose folders resolve to other project roots than the sheet showed
 * (a symlink repointed, a nested `git init`): it writes the roots it was confirmed for, or
 * nothing, as the hand routes' hold wrote the roots it resolved when it began.
 */
export function refuseIfRootsMoved(
  context: CapabilityHandlerContext,
  roots: readonly string[] | null
): void {
  if (!context.personConfirmedIt || context.heldState === undefined) return;
  if (sealHeldState(rootsHeld(roots)) !== context.heldState) {
    refuse('ACCOUNT_RULES_CHANGED', S.changed);
  }
}
