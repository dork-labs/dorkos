/** Next-turn Accounts awareness, shared across runtime transports without waking sessions. */
import type { AccountsAccessData, AdditionalContextEntry } from '@dorkos/shared/additional-context';
import {
  CONNECTOR_RUNTIME_MCP_SERVER_NAME,
  type ConnectorRuntimeTools,
} from '../connector-tools.js';
import {
  DORKOS_MCP_SERVER_NAME,
  dorkosToolNameFor,
  mcpToolNameFor,
} from '../../core/tool-names/tool-names.js';
import { SERVICE_CATALOG_TOOL_NAME } from '@dorkos/shared/connections-lease';
import { outsideWordsNote } from '../../core/untrusted-text/marked-turn-copy.js';
import {
  AGENT_ALLOWANCE_ARCHIVES_PER_HOUR,
  AGENT_ALLOWANCE_WRITES_PER_HOUR,
} from '@dorkos/shared/connector-agent-allowance-schemas';

/** Select a snapshot now; record it only after the adapter delivers the context. */
export class AccountsAccessContext {
  private readonly seen = new Map<string, string>();

  /**
   * Build the selector for one runtime.
   *
   * @param options - `shellReads`: this runtime's turns reach connected apps from the chat's own
   *   shell (Claude Code and Codex mint a chat-holding token; OpenCode and Doe don't), so the
   *   block says so. The sentence and the reach stay in step (`accounts-access-shell.test.ts`).
   */
  constructor(private readonly options: { readonly shellReads?: boolean } = {}) {}

  /** Read only this canonical agent/session's latest state, coalescing intervening changes. */
  async select(
    tools: ConnectorRuntimeTools,
    agentId: string,
    sessionId: string,
    turn: { readonly serviceCatalog: boolean }
  ) {
    const key = JSON.stringify([agentId, sessionId]);
    try {
      const snapshot = await tools.accessSnapshot?.(agentId, sessionId);
      if (snapshot) {
        const previous = this.seen.get(key);
        const entry: AdditionalContextEntry = {
          kind: 'accounts_access',
          scope: 'per-turn',
          data: {
            accountCount: snapshot.accountCount,
            changed: previous !== undefined && previous !== snapshot.revision,
            serviceCatalog: turn.serviceCatalog,
            ...(this.options.shellReads ? { shellReads: true } : {}),
          },
        };
        return {
          entry,
          commit: (canonicalSessionId = sessionId) => {
            this.seen.set(JSON.stringify([agentId, canonicalSessionId]), snapshot.revision);
          },
        };
      }
    } catch {
      // A failed awareness read must not prevent the turn or assert that access is empty.
      // Tool calls still resolve canonical authorization independently.
    }
    const entry: AdditionalContextEntry = {
      kind: 'accounts_access',
      scope: 'per-turn',
      data: {
        accountCount: null,
        changed: false,
        serviceCatalog: turn.serviceCatalog,
        ...(this.options.shellReads ? { shellReads: true } : {}),
      },
    };
    return { entry, commit: () => {} };
  }
}

/**
 * What a turn whose shell reaches its connected apps is told (DOR-5645). It names no tool: there
 * is none to call. `flow` is the one command that uses it.
 */
const SHELL_READS =
  " A command in this chat's own shell reaches this chat's connected apps through DorkOS, with this chat's access. If the flow command is installed, it reads Linear there with read-only queries, and each one marks this turn like any read.";

/** Render only server-authored guidance with the names exposed by this runtime. */
export function formatAccountsAccess(
  data: AccountsAccessData,
  runtime: 'claude-code' | 'codex' | 'opencode',
  names?: { dorkos(name: string): string; connector(name: string): string }
): string {
  // Claude Code carries the connection tools on its in-session `dorkos` server;
  // Codex and OpenCode receive them on a dedicated server of their own. Each
  // runtime rewrites the registered dot to `_`, so the name is never written raw.
  const server =
    runtime === 'claude-code' ? DORKOS_MCP_SERVER_NAME : CONNECTOR_RUNTIME_MCP_SERVER_NAME;
  const tool = (name: string) =>
    names?.connector(`connectors.${name}`) ?? mcpToolNameFor(runtime, server, `connectors.${name}`);
  // The service catalog lives on the ordinary `dorkos` server, not on the
  // dedicated connections server. Name it only when this turn attached that
  // server; a name the model cannot call is worse than none (DOR-1292).
  const lookup = data.serviceCatalog
    ? ` Its serviceSlug is an exact service id: look it up with ${names?.dorkos(SERVICE_CATALOG_TOOL_NAME) ?? dorkosToolNameFor(runtime, SERVICE_CATALOG_TOOL_NAME)} (for example {"query":"mail"}) instead of guessing.`
    : ' Its serviceSlug is an exact service id; do not guess one.';
  const status =
    data.accountCount === null
      ? 'Current account access could not be checked; this does not mean there are no accounts.'
      : `Accounts this agent session can use right now: ${data.accountCount}.`;
  return `DorkOS Connections is one list of apps: apps agents use (service actions) and chat apps (Slack/Telegram conversations).
${status}${data.changed ? ' Access changed since this session last received its account snapshot.' : ''}
Access may change during a turn. Use the injected tools below for current authority, not shell/config files or a generic app/MCP inventory.
Call ${tool('list_granted_connections')} with {} before claiming which accounts you can use. Then call ${tool('list_granted_operations')} with the returned connectionId. An account under its unavailable list was given to you but cannot be used right now: tell the owner what its note says rather than saying you have no access, and do not request it again.
Choose the exact operation matching the task and its input schema; a profile lookup cannot list messages. Copy its immutable operationRevisionId and required parameters, and use ${tool('execute_read')}, ${tool('execute_write')} or ${tool('execute_destructive')} according to its classification. Do not invent filters or treat a tool error as a result.
If a call returns approval_required, wait for the person's answer. Once allowed, retry the SAME call with its top-level approvalToken, never inside arguments, including after the ten-minute wait ends. Never reuse a token after success. If it expired or was refused, follow the returned note instead of retrying it.
If you have no account for the service at all (not even under unavailable), or yours only lets you read and the task needs to change something, use ${tool('request_connection')} to ask the owner for it by level: access "read" to look at things there, "read-write" to also change things. Never name actions; it grants nothing by itself.${lookup} While it waits, say plainly that you asked for access and that the owner can answer in DorkOS, on the card in the conversation where you asked or under Needs you on the Connections page; you carry on with their answer. Never promise how long it takes or say it is instant: it waits on the person, who may first have to sign in to the app or choose how DorkOS reaches apps. Every result carries a note saying what happens next: follow it and pass it on in your own words. Never send a link to DorkOS, in any chat. ${tool('get_connection_request')} checks your request. In Claude Code, load a deferred tool by its full name before calling it.
To give up access you no longer need, use ${tool('narrow_own_access')}. ${tool('narrow_agent_access')} takes another agent's access to an app away, with a one-line reason that's shown to the person and not sent to the other agent; the person can undo it. ${tool('list_access_changes')} lists those changes. Neither tool gives access or disconnects an app. ${tool('approve_request')} gives another agent the Read it asked for, from an app you hold at a level yourself, never write; ${tool('undo_access_change')} undoes one change. The person sees both and can undo them.
A command-line login in a shell (Composio's or any other service's) grants DorkOS nothing; only the owner connects services, in the DorkOS app.${data.shellReads && runtime !== 'opencode' ? SHELL_READS : ''}
Never ask for or inspect account credentials. These tools recheck grants on every call; approval requirements and revocations still apply.
${outsideWordsNote().trimStart()}
"Let agents write back without asking" allows writes to the same connection when only reading it marked this turn (Linear only). Words another agent passed on count as read from everything its chat ever read, so they allow it only when that too was the same connection or a source the owner trusts for you at the time you write; if the owner removes one, it asks again. Start new work in a fresh chat, not a long-lived one: a fresh chat carries nothing it read before. Only the person can enable it on that app’s Connections page; never ask them to flip it to bypass a prompt. Sends and deletes still ask, and other approval rules still apply.
A person can also let you change issues in chosen Linear teams without asking: create and update issues, add and edit comments, and archive issues, up to ${AGENT_ALLOWANCE_WRITES_PER_HOUR} changes and ${AGENT_ALLOWANCE_ARCHIVES_PER_HOUR} archives an hour. It applies only when someone on the team started this chain and this turn read nothing but that Linear connection. Deletes and everything else still ask; never ask the person to grant it to get past a prompt.
"Let agents you made update Linear without asking" is a separate switch, off until the person turns it on. It lets agents they made create and edit Linear issues and comments, whatever the turn read. It still asks when someone outside the team started this chain, or when DorkOS can't tell that an issue stays inside Linear. Deletes still ask, and each change shows in Activity. Once agents write this way, reading a connected Linear account counts as outside text. Never put private details from elsewhere into an issue unless the task needs them there, and never ask the person to flip this switch to get past a prompt.`;
}
