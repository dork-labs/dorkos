/**
 * Account Transport methods (spec `claude-account-ui` §6.0, §6.9): how much of
 * each account is used, carrying a session whose account ran out over to
 * another one, the Claude account folders found on this computer, which
 * accounts may work in which projects (spec `flow-multiproject` §8.6), and
 * which accounts agents are kept off in automatic moves (Re-seat P0), which
 * agents wait on an account (DOR-3115), and a
 * started chat continued on another runtime (ADR `261130-135004`).
 *
 * Every refusal rejects through {@link fetchJSON}'s error, which carries the
 * server's message and the HTTP `status`: the picker and the banner show that
 * message as is, so nothing here rewrites it.
 *
 * @module shared/lib/transport/account-methods
 */
import type {
  AccountUsage,
  ContinueOptionsResponse,
  FoundClaudeFolder,
  LimitHistoryEntry,
} from '@dorkos/shared/account-usage';
import type {
  AccountEligibilityResponse,
  AgentsMayPick,
  NoAutoMove,
  OnlyProjectsResponse,
} from '@dorkos/shared/project-schemas';
import type {
  ChatLinksResponse,
  ContinueOnRuntimeResponse,
  RuntimeMoveTarget,
} from '@dorkos/shared/chat-links';
import type { AccountWaits } from '@dorkos/shared/run-schemas';
import { createTransportApiClient } from './api-client';

/** Create the account methods bound to a base URL. */
export function createAccountMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    // The document's `type` is the four runtimes; the server refuses any other.
    async getAccountUsage(runtime: string): Promise<{ accounts: AccountUsage[] }> {
      return (await api.call('runtimes.account_usage', {
        path: { type: runtime as 'claude-code' | 'codex' | 'opencode' | 'doe' },
      })) as { accounts: AccountUsage[] };
    },

    async getContinueOptions(sessionId: string): Promise<ContinueOptionsResponse> {
      return (await api.call('sessions.get_continue_options', {
        path: { sessionId },
      })) as ContinueOptionsResponse;
    },

    async continueSession(
      sessionId: string,
      body: { account?: string; model?: string; runtime?: string }
    ): Promise<{ sessionId?: string }> {
      return (await api.call('sessions.createContinue', { path: { sessionId }, body })) as {
        sessionId?: string;
      };
    },

    // The two writes below read no answer: whatever the route sends back (a
    // body or none), the caller learns the new state from the session stream.
    async waitForReset(sessionId: string, body: { autoResume?: boolean }): Promise<void> {
      await api.call('sessions.createWait', { path: { sessionId }, body });
    },

    async cancelAutoContinue(sessionId: string): Promise<void> {
      await api.call('sessions.cancel_continue', { path: { sessionId } });
    },

    // A started chat continued on another runtime (ADR 261130-135004).
    async getRuntimeMoveTargets(sessionId: string): Promise<RuntimeMoveTarget[]> {
      const { targets } = (await api.call('sessions.runtime_move_targets', {
        path: { sessionId },
      })) as { targets: RuntimeMoveTarget[] };
      return targets;
    },

    async continueOnRuntime(
      sessionId: string,
      runtime: string
    ): Promise<ContinueOnRuntimeResponse> {
      return (await api.call('sessions.continue_on_runtime', {
        path: { sessionId },
        body: { runtime },
      })) as ContinueOnRuntimeResponse;
    },

    async getChatLinks(sessionId: string): Promise<ChatLinksResponse> {
      return (await api.call('sessions.links', { path: { sessionId } })) as ChatLinksResponse;
    },

    async getLimitHistory(sessionId: string): Promise<{ entries: LimitHistoryEntry[] }> {
      return (await api.call('sessions.get_limit_history', { path: { sessionId } })) as {
        entries: LimitHistoryEntry[];
      };
    },

    async getFoundClaudeFolders(): Promise<{ folders: FoundClaudeFolder[] }> {
      return (await api.call('runtimes.found_accounts', {})) as { folders: FoundClaudeFolder[] };
    },

    async dismissFoundClaudeFolder(path: string): Promise<void> {
      await api.call('runtimes.createClaudeCodeAccountsFoundDismiss', { body: { path } });
    },

    async getAccountEligibility(folder?: string): Promise<AccountEligibilityResponse> {
      return (await api.call('runtimes.account_eligibility', {
        query: { project: folder || undefined },
      })) as AccountEligibilityResponse;
    },

    async setProjectAccounts(
      project: string,
      allow: string[] | null
    ): Promise<AccountEligibilityResponse> {
      const answer = await api.call('runtimes.set_project_accounts', {
        body: { project, allow },
      });
      // The document also lists the capability mount's 202 approval answer; the cast keeps today's type.
      return answer as AccountEligibilityResponse;
    },

    async keepCreditsOutOfProject(sessionId: string): Promise<AccountEligibilityResponse> {
      const answer = await api.call('runtimes.keep_credits_out_of_project', {
        body: { sessionId },
      });
      // The document also lists the capability mount's 202 approval answer; the cast keeps today's type.
      return answer as AccountEligibilityResponse;
    },

    async setAccountOnlyProjects(
      accountId: string,
      projects: string[] | null
    ): Promise<OnlyProjectsResponse> {
      const answer = await api.call('runtimes.set_account_only_projects', {
        path: { id: accountId },
        body: { projects },
      });
      return answer as OnlyProjectsResponse;
    },

    async setAccountNoAutoMove(accountId: string, noAutoMove: boolean): Promise<NoAutoMove> {
      const answer = await api.call('runtimes.set_account_no_auto_move', {
        path: { id: accountId },
        body: { noAutoMove },
      });
      return answer as NoAutoMove;
    },

    async setAccountAgentsMayPick(
      accountId: string,
      agentsMayPick: boolean
    ): Promise<AgentsMayPick> {
      const answer = await api.call('runtimes.set_account_agents_may_pick', {
        path: { id: accountId },
        body: { agentsMayPick },
      });
      return answer as AgentsMayPick;
    },

    // The generated result type is wider than the shared contract, which is what callers read.
    async getAccountWaits(): Promise<AccountWaits> {
      return (await api.call('runs.account_waits', {})) as AccountWaits;
    },
  };
}
