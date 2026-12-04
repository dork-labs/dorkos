/**
 * What `update_agent_execution` reaches in other domains to propose an agent's
 * account (DOR-3591), handed in as `AgentToolDeps.accountReach` and built at
 * boot (`startup/agent-tool-reach/account-tool-reach.ts`), so this domain
 * imports none of them: the accounts and their usage, the shared filter, the
 * agent file's pin, and the audit trail.
 *
 * @module services/core/operator/agent-execution/agent-account-reach
 */
import type { AgentIdentity } from '../../agent-identity/agent-identity-service.js';

/** An account as a card and a record name it. */
export interface NamedAccount {
  id: string;
  label: string;
}

/** The verdict on one proposed account. */
export type AccountProposalVerdict =
  | {
      ok: true;
      /** The account the agent would run on; for `null`, what the default resolves to. */
      account: NamedAccount;
      /** Its state when it can't take work now ("out until 3:00 PM"), else `null`. */
      state: string | null;
    }
  | { ok: false; reason: string };

/** Where a proposal is judged. */
export interface AccountProposalScope {
  /** The agent's runtime once the change lands (the proposed one, when a call changes both). */
  runtime: string;
  /** The target agent's home, which its project is read from; never the caller's folder. */
  home: string;
  /** The target agent's id. */
  agentId: string;
}

/** Who asked for an account change, as the door saw them. Never the target agent. */
export interface AccountProposer {
  /** The verified agent, when its token resolved. */
  identity?: AgentIdentity;
  /** Whether a token was presented at all, resolved or not. */
  agentIdentityPresented?: boolean;
  /** The MCP server the call came through; absent for HTTP. */
  mcpServer?: 'in-session' | 'external';
  /** A person made the change themselves: the request's own scope names them. */
  person?: boolean;
}

/** One approved account change, for the record. */
export interface AccountChangeRecord {
  agent: { id: string; name: string };
  from: NamedAccount | null;
  to: NamedAccount;
  proposer: AccountProposer;
  /**
   * Who approved: the signed-in account that said yes, or `null` for the owner
   * at this computer with login off, who is not a named person (M5).
   */
  approvedBy: string | null;
  /** The card a person answered, when one was. */
  approvalId?: string;
}

/** The account tool's reach in other domains. */
export interface AgentAccountReach {
  /**
   * Judge a proposed account for an agent by the one shared filter, against
   * the state now (the person's switch included).
   *
   * @param accountId - The account proposed, or `null` for the default, judged
   *   as the account it resolves to in the agent's project.
   * @param scope - The target agent.
   */
  judge(accountId: string | null, scope: AccountProposalScope): Promise<AccountProposalVerdict>;
  /**
   * How a card names the account an agent has now, or `null` for none set.
   *
   * @param accountId - The account in the agent's file, if any.
   */
  currentName(accountId: string | null | undefined): string | null;
  /**
   * How a card names the account an agent with none set runs on now: its
   * label, or `null` when DorkOS can't tell (DOR-5626).
   *
   * @param scope - The target agent.
   */
  defaultName(scope: AccountProposalScope): Promise<string | null>;
  /**
   * Run a write a person approved, moving the agent file's pin with it only
   * when the person's last yes is the file as it was before the write.
   *
   * @param target - The agent and its home.
   * @param write - The write.
   */
  withPersonRepin<T>(
    target: { agentId: string; home: string },
    write: () => Promise<T>
  ): Promise<T>;
  /**
   * Record an approved change: who asked, who approved (in a field of its
   * own, DOR-5626), old → new.
   *
   * @param change - The change.
   */
  recordChange(change: AccountChangeRecord): void;
}
