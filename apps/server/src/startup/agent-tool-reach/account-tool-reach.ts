/**
 * What `update_agent_execution` reaches in other domains to propose an agent's
 * account (DOR-3591), built where the tool deps are built
 * (`AgentToolDeps.accountReach`). Boot code may import every domain;
 * `services/core/operator/` does not, so it is handed these.
 *
 * Any agent may ask, for any agent; a person answers the card, and the
 * requester cannot. What a card cannot fix is refused before one is raised: an
 * account that is not registered (the never-use folders are dropped from the
 * registry itself), not allowed in the agent's project, kept out of automatic
 * moves, DorkOS credits, the main sign-in unless the person lets agents use it,
 * or a sign-in that needs a look. Main and credits are judged by folder, so a
 * row on either folder, an alias of it, or `null` resolving to it, is refused
 * like the account itself.
 *
 * The decision is the one shared filter, `mayStandOn` (`reseatCandidates` then
 * `mayPickAccount`), so "who may be picked" lives in one place for the account
 * rule, the reseat tool and this card. The rest only says why, in words. Room
 * is not part of it: an account that is out or signed out may be proposed, and
 * the card says which (Security, Q1). The tool judges twice: when the card is
 * raised, and again at the write, against the state then (M3).
 *
 * @module startup/agent-tool-reach/account-tool-reach
 */
import { CREDITS_ACCOUNT_ID, IMPLICIT_ACCOUNT_ID } from '@dorkos/shared/account-usage';
import { revealHiddenApprovalText } from '@dorkos/shared/approval-schemas';
import type { AuditActor, AuditApprover } from '@dorkos/shared/audit-schemas';
import { renderRequesterLabel } from '../../services/core/approvals/index.js';
import { configManager } from '../../services/core/config-manager.js';
import { projectOfFolderOrThrow } from '../../services/core/usage/account-eligibility.js';
import {
  coreRanking,
  formatShortLocalTime,
  type RankedAccount,
} from '../../services/core/usage/account-ranking.js';
import { getAccountUsageStore } from '../../services/core/usage/current-usage-store.js';
import {
  accountRoomOf,
  isMainAccount,
  mayStandOn,
} from '../../services/rooms/reseat/reseat-accounts.js';
import { resolveLaunchAccountRoot } from '../../services/runtimes/claude-code/claude-config-dir.js';
import { withPersonRepin } from '../../services/runtimes/claude-code/folder-settings/folder-config-consent.js';
import { auditTrail, recordAudit } from '../../services/record/audit/audit-trail.js';
import type {
  AccountChangeRecord,
  AccountProposalScope,
  AccountProposalVerdict,
  AccountProposer,
  AgentAccountReach,
} from '../../services/core/operator/agent-execution/agent-account-reach.js';

/** The one runtime whose agents name an account. */
const ACCOUNT_RUNTIME = 'claude-code';

/** How the record names whoever answered a card with login off. */
const LOCAL_OPERATOR = 'Local operator';

/**
 * Refusals, said to the agent that asked.
 *
 * @internal Exported for testing.
 */
export const ACCOUNT_PROPOSAL_REFUSALS = {
  notClaudeCode: 'Only an agent that runs on Claude Code has an account. Nothing was changed.',
  noProject: "DorkOS couldn't tell which project this agent works in. Nothing was changed.",
  unknown: 'No account by that name. Name one from Settings → Runtimes. Nothing was changed.',
  notAllowed: "That account isn't allowed in this agent's project. Nothing was changed.",
  credits: 'Only a person can put an agent on DorkOS credits. Nothing was changed.',
  main:
    'Agents can’t be put on the main sign-in unless a person allows it in Settings → Runtimes. ' +
    'Nothing was changed.',
  keptOut: 'A person kept agents off that account. Nothing was changed.',
  signin: 'That account’s sign-in needs a look in Settings first. Nothing was changed.',
  noDefault: 'No account can run this agent’s project by default. Nothing was changed.',
} as const;

/**
 * Whether the person lets agents use the main sign-in (`runtimes.agentsUseMainSignIn`).
 * Read at each call, so a switch turned off between the card and the yes refuses.
 */
function agentsMayUseMainSignIn(): boolean {
  try {
    return configManager?.get('runtimes')?.agentsUseMainSignIn === true;
  } catch {
    return false;
  }
}

/**
 * Judge a proposed account for an agent, by the one shared filter.
 *
 * @param accountId - The account proposed, or `null` for the default, which is
 *   judged as the account it resolves to in the agent's project.
 * @param scope - The target agent, and the person's `runtimes.agentsUseMainSignIn`.
 * @internal Exported for testing.
 */
export async function judgeProposedAccount(
  accountId: string | null,
  scope: AccountProposalScope & { mainForAgents: boolean }
): Promise<AccountProposalVerdict> {
  const refuse = (reason: string): AccountProposalVerdict => ({ ok: false, reason });
  if (scope.runtime !== ACCOUNT_RUNTIME) return refuse(ACCOUNT_PROPOSAL_REFUSALS.notClaudeCode);
  let project: Awaited<ReturnType<typeof projectOfFolderOrThrow>>;
  try {
    project = await projectOfFolderOrThrow(scope.home);
  } catch {
    return refuse(ACCOUNT_PROPOSAL_REFUSALS.noProject);
  }
  let id = accountId;
  if (id === null) {
    const resolved = resolveLaunchAccountRoot({ agentId: scope.agentId, project });
    if (!resolved.ok) return refuse(ACCOUNT_PROPOSAL_REFUSALS.noDefault);
    id = resolved.accountId;
  }
  if (id === CREDITS_ACCOUNT_ID) return refuse(ACCOUNT_PROPOSAL_REFUSALS.credits);
  const row = coreRanking(ACCOUNT_RUNTIME, project).find((candidate) => candidate.id === id);
  if (!row) {
    return refuse(
      registeredLabel(id) === null
        ? ACCOUNT_PROPOSAL_REFUSALS.unknown
        : ACCOUNT_PROPOSAL_REFUSALS.notAllowed
    );
  }
  if (!mayStandOn(row, scope.runtime, scope.mainForAgents)) return refuse(whyNot(row));
  return { ok: true, account: { id: row.id, label: row.label ?? row.id }, state: stateOf(row) };
}

/** Why the shared filter turned an account down, in the words the agent reads. */
function whyNot(row: RankedAccount): string {
  if (row.creditsFolder === true) return ACCOUNT_PROPOSAL_REFUSALS.credits;
  if (isMainAccount(row)) return ACCOUNT_PROPOSAL_REFUSALS.main;
  if (row.noAutoMove === true) return ACCOUNT_PROPOSAL_REFUSALS.keptOut;
  return ACCOUNT_PROPOSAL_REFUSALS.signin;
}

/** An account's state when it can't take work now, as the card says it, else `null`. */
function stateOf(row: RankedAccount): string | null {
  const room = accountRoomOf(row);
  if (room === 'signed-out') return 'signed out';
  if (room === 'nearly-out') return 'almost out of usage';
  if (room !== 'out') return null;
  const resetsAt = row.usage.limit?.resetsAt;
  const until = resetsAt ? formatShortLocalTime(resetsAt) : null;
  return until ? `out until ${until}` : 'out of usage';
}

/** A registered account's label (its id when unnamed), or `null` when nothing by that id is registered. */
function registeredLabel(id: string): string | null {
  const store = getAccountUsageStore();
  const account = store?.listAccounts(ACCOUNT_RUNTIME).find((row) => row.id === id);
  return account ? (account.label ?? account.id) : null;
}

/**
 * How a card names the account an agent has now: its label, "DorkOS credits",
 * the id when nothing by it is registered any more, or `null` for none set.
 *
 * @param accountId - The account in the agent's file, if any.
 */
function currentAccountName(accountId: string | null | undefined): string | null {
  if (!accountId) return null;
  if (accountId === CREDITS_ACCOUNT_ID) return 'DorkOS credits';
  return registeredLabel(accountId) ?? (accountId === IMPLICIT_ACCOUNT_ID ? 'Main' : accountId);
}

/**
 * How a card names the account an agent with none set runs on now: the label
 * of what the default resolves to in its project, or `null` when DorkOS can't
 * tell (DOR-5626). Read at each call, like the verdict.
 *
 * @param scope - The target agent.
 */
async function defaultAccountName(scope: AccountProposalScope): Promise<string | null> {
  if (scope.runtime !== ACCOUNT_RUNTIME) return null;
  try {
    const project = await projectOfFolderOrThrow(scope.home);
    const resolved = resolveLaunchAccountRoot({ agentId: scope.agentId, project });
    return resolved.ok ? currentAccountName(resolved.accountId) : null;
  } catch {
    return null;
  }
}

/**
 * Who said yes (M5), for the record's own field (DOR-5626): the signed-in
 * account, or, with login off, the local operator, who is no named person.
 * With login off nobody is signed in to say who answered, so the row records
 * the unidentified id, not the owner's.
 */
function approverOf(approvedBy: string | null): AuditApprover | undefined {
  const accounts = auditTrail()?.accounts;
  if (!accounts) return undefined;
  if (approvedBy === null) {
    const { accountId } = accounts.unidentified(LOCAL_OPERATOR);
    return { accountId, name: LOCAL_OPERATOR, signedIn: false };
  }
  const { accountId, name } = accounts.forUser(approvedBy);
  return { accountId, name, signedIn: true };
}

/**
 * Who asked, as they are (M5): the verified agent; an agent whose token could
 * not be verified; or an unnamed caller and the door it came through. Never
 * the person, and never the target agent. A person acting directly is the
 * request's own scope, so no actor is set.
 */
function proposerActor(proposer: AccountProposer): AuditActor | undefined {
  const accounts = auditTrail()?.accounts;
  if (!accounts || proposer.person) return undefined;
  if (proposer.identity) return accounts.forAgentIdentity(proposer.identity);
  if (proposer.agentIdentityPresented) {
    return accounts.unidentified('An agent whose token could not be verified');
  }
  const door =
    proposer.mcpServer === 'external'
      ? 'external MCP'
      : proposer.mcpServer === 'in-session'
        ? 'a chat'
        : 'HTTP';
  return accounts.unidentified(`An unnamed caller over ${door}`);
}

/**
 * Record an approved account change (M5): who asked, who approved with how
 * their sign-in stood (its own field, DOR-5626), old → new by id and label,
 * and the card answered.
 *
 * @param change - The change.
 */
function recordAccountChange(change: AccountChangeRecord): void {
  const actor = proposerActor(change.proposer);
  const approver = approverOf(change.approvedBy);
  const approvedBy =
    approver === undefined || !approver.signedIn
      ? `${LOCAL_OPERATOR}, login off`
      : `${approver.name}, signed in`;
  // The agent's own name, which it chooses: hidden characters shown as marks,
  // then capped and swept like a requester's name on a card.
  const agentName = renderRequesterLabel(revealHiddenApprovalText(change.agent.name));
  recordAudit({
    ...(actor ? { actor } : {}),
    // Only for a card a person answered: a person acting directly is the request's own scope.
    ...(approver && change.approvalId ? { approver } : {}),
    action: 'agent.account_changed',
    operation: 'modify',
    target: { type: 'agent', id: change.agent.id, name: agentName },
    outcome: 'ok',
    change: [{ field: 'account', before: change.from, after: change.to }],
    ...(change.approvalId ? { links: { approvalId: change.approvalId } } : {}),
    summary: `${agentName} now runs on ${change.to.label}. Approved by ${approvedBy}.`,
    visibility: 'space',
  });
}

/** The account tool's reach, over this process's live services. */
export function createAccountToolReach(): AgentAccountReach {
  return {
    judge: (accountId, scope) =>
      judgeProposedAccount(accountId, { ...scope, mainForAgents: agentsMayUseMainSignIn() }),
    currentName: (accountId) => currentAccountName(accountId),
    defaultName: (scope) => defaultAccountName(scope),
    // Only the pin's own move (M4): an edit held for a card stays held.
    withPersonRepin: (target, write) =>
      withPersonRepin(target, 'manifest', "a person approved an agent's account", write),
    recordChange: (change) => recordAccountChange(change),
  };
}
