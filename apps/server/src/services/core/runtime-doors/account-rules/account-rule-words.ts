/**
 * The words of the account-rule writes on the capability mount (DOR-4978): which Claude accounts
 * work in which projects, whether agents move to an account on their own, and whether agents may
 * pick one (`account-rule-capabilities.ts`). The person bar's copy and the refusals are the hand
 * routes' own, but for two: the hand routes named the unknown account ids inside the sentence,
 * and the mount's refusals are fixed sentences, so the ids ride beside it in a field (`unknown`,
 * or `accountId`).
 *
 * @module services/core/runtime-doors/account-rules/account-rule-words
 */
import { z } from 'zod';
import type { PersonBarCopy } from '@dorkos/shared/capabilities';
import type { ProblemCode } from '@dorkos/shared/problem';

/** What the person bar says when anything but a person tries to change an account rule. */
export const ACCOUNT_RULES_BAR: PersonBarCopy = {
  code: 'person_only',
  subject: 'where each Claude account may be used',
  agent:
    'DorkOS changed nothing. Which projects a Claude account may work in is a decision ' +
    'only a person makes. Ask them to change it in Settings → Runtimes.',
};

/** What the person bar says when anything but a person flips an account's automatic-move switch. */
export const NO_AUTO_MOVE_BAR: PersonBarCopy = {
  code: 'person_only',
  subject: 'whether agents move to each Claude account automatically',
  agent:
    'DorkOS changed nothing. Whether agents move to a Claude account automatically is a ' +
    'decision only a person makes. Ask them to change it in Settings → Runtimes.',
};

/** What the person bar says when anything but a person flips an account's agents-may-pick switch. */
export const AGENTS_MAY_PICK_BAR: PersonBarCopy = {
  code: 'person_only',
  subject: 'which Claude accounts agents may pick',
  agent:
    'DorkOS changed nothing. Which Claude accounts agents may pick is a decision only a ' +
    'person makes. Ask them to change it in Settings → Runtimes.',
};

/** Every sentence the account-rule writes refuse with. */
export const ACCOUNT_RULE_SENTENCES = {
  noProject: 'That folder isn’t in a project (a git repository), so it has no account list.',
  unknownAccounts: 'One of those Claude accounts doesn’t exist.',
  noAccount: 'There is no Claude account with that id.',
  // The agents-may-pick route already said a fixed sentence; it keeps it.
  noPickableAccount: 'No Claude account has that name.',
  notAProject: 'A folder isn’t a project DorkOS can use (a git repository it may open).',
  changed: 'Where this account may work changed. Try again.',
  projectAccountsFailed: 'Could not save which accounts this project may use.',
  onlyProjectsFailed: 'Could not save which projects this account may use.',
  noAutoMoveFailed: 'Could not save whether agents move to this account.',
  agentsMayPickFailed: 'Could not save whether agents may pick this account.',
} as const;

const S = ACCOUNT_RULE_SENTENCES;

/** What an unknown-accounts refusal carries beside its sentence: the ids, and nothing else. */
const UnknownAccounts = z.object({ unknown: z.array(z.string()) });

/** What a no-such-account refusal carries beside its sentence: the id, and nothing else. */
const NoSuchAccount = z.object({ accountId: z.string() });

/** One refusal: its problem code, its fixed sentence, and the fields it carries. */
interface AccountRuleRefusal {
  readonly code: ProblemCode;
  readonly detail: string;
  readonly alsoSays?: readonly string[];
  readonly extensions?: (payload: unknown) => Readonly<Record<string, unknown>> | undefined;
}

/** The members a schema reads off a refusal's payload, or none. */
function membersBy(schema: z.ZodType<Record<string, unknown>>) {
  return (payload: unknown) => {
    const read = schema.safeParse(payload);
    return read.success ? read.data : undefined;
  };
}

/**
 * The account-rule writes' tool codes, each with its problem code and fixed sentence, as the
 * mount's refusal table takes them (`routes/capability-refusals.ts`, through
 * `runtime-read-refusals.ts`). A folder outside the boundary is the shared `OUTSIDE_FOLDER`.
 */
export const ACCOUNT_RULE_TOOL_REFUSALS: Readonly<Record<string, AccountRuleRefusal>> = {
  ACCOUNT_RULES_NO_PROJECT: { code: 'not_found', detail: S.noProject },
  ACCOUNT_RULES_UNKNOWN_ACCOUNTS: {
    code: 'invalid_request',
    detail: S.unknownAccounts,
    extensions: membersBy(UnknownAccounts),
  },
  ACCOUNT_RULES_NO_ACCOUNT: {
    code: 'not_found',
    detail: S.noAccount,
    alsoSays: [S.noPickableAccount],
    extensions: membersBy(NoSuchAccount),
  },
  ACCOUNT_RULES_NOT_A_PROJECT: { code: 'invalid_request', detail: S.notAProject },
  ACCOUNT_RULES_CHANGED: { code: 'precondition_failed', detail: S.changed },
  ACCOUNT_RULES_FAILED: {
    code: 'internal_error',
    detail: S.projectAccountsFailed,
    alsoSays: [S.onlyProjectsFailed, S.noAutoMoveFailed, S.agentsMayPickFailed],
  },
};
