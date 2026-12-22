/**
 * What `accounts_usage_breakdown` reads in other domains (DOR-3590), built
 * where the core tools' reach is built (`CoreToolReach.usageBreakdown`). Boot
 * code may import every domain; `services/core/operator/agent-tools/` does
 * not, so it is handed these.
 *
 * - Each chat's tokens come from Claude's transcripts in the account's own
 *   folder (the runtime owns that format).
 * - Who started a chat comes from the session's records through the work
 *   graph, which follows a carry-over too; a chat's agent is its binding, or
 *   the agent home its folder resolves to.
 * - Who may read a chat is the audit read side's one rule, as the work graph's
 *   reads and the session reads ask it; a title and its outside words are the
 *   chat's own.
 *
 * Each is read from its module at call time, never when this module loads.
 *
 * @module startup/agent-tool-reach/usage-breakdown-reach
 */
import { readAccountTranscriptTokens } from '../../services/runtimes/claude-code/accounts/transcript-tokens.js';
import { chatStartersOf, getWorkGraphDb } from '../../services/work-graph/index.js';
import { sessionAgentOf } from '../../services/core/agent-identity/session-agent.js';
import { readerFor } from '../../services/record/audit/audit-capabilities.js';
import { readableSessionIds } from '../../services/record/audit/session-visibility.js';
import { auditTrail } from '../../services/record/audit/audit-trail.js';
import { chatTitleOf } from '../../services/conversations/chat-messages/chat-message-wiring.js';
import { chatHoldsOutsideText } from '../../services/core/turn-power/chat-outside-words.js';
import { markCallerTurnOutsider } from '../../services/core/capabilities/mark-caller-turn.js';
import type { UsageBreakdownReach } from '../../services/core/operator/agent-tools/usage-breakdown-tool.js';

/** The breakdown's reach, over this process's live services. */
export function createUsageBreakdownReach(): UsageBreakdownReach {
  return {
    transcriptTokens: (accountRoot, from, to) => readAccountTranscriptTokens(accountRoot, from, to),
    startersOf: (chatIds) => chatStartersOf(chatIds),
    agentPathsOf: (chatIds) => {
      // The DorkOS database the work graph was handed at boot; none before then.
      const db = getWorkGraphDb();
      const paths = new Map<string, string>();
      if (!db) return paths;
      for (const chatId of chatIds) {
        const agentPath = sessionAgentOf(db, chatId);
        if (agentPath !== undefined) paths.set(chatId, agentPath);
      }
      return paths;
    },
    readableBy: (context, chatIds) =>
      readableSessionIds(readerFor({ accounts: auditTrail()?.accounts }, context), chatIds),
    titleOf: (chatId) => chatTitleOf(chatId),
    holdsOutsideText: (chatId) => chatHoldsOutsideText(chatId),
    markOutside: (context) =>
      markCallerTurnOutsider(context, { kind: 'chat', tool: 'accounts.usage_breakdown' }),
  };
}
