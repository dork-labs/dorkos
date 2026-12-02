import type { Context } from 'hono';
import { problem } from '@dorkos/http-kit';
import type { HistoryRead } from '@dorkos/shared/types';
import type { ApiEnv } from '../http/api-chain.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { getMessageQueueStore } from '../services/session/message-queue-store.js';
import { queueKeyOf } from '../services/session/resolution/session-key-registry.js';
import {
  commandChatScope,
  commandScopeCallerOf,
  type CommandChatDeps,
} from '../startup/steps/capability-wiring/command-chat-scope.js';

/** The person’s exact command input, requested separately from ordinary chat history. */
export async function sessionCommandRetry(
  c: Context<ApiEnv>,
  deps: CommandChatDeps,
  sessionId: string,
  messageId: unknown,
  source: unknown,
  cwd?: string
): Promise<Response> {
  c.header('Cache-Control', 'no-store');
  const missing = () => problem(c, 'not_found', { detail: 'No message has that id.' });
  if (typeof messageId !== 'string' || !messageId || messageId.length > 256) return missing();
  if (source !== undefined && source !== 'restored') return missing();
  try {
    const scope = await commandChatScope(
      deps,
      commandScopeCallerOf(honoRequestFacts(c)),
      sessionId,
      cwd
    );
    if (!scope?.directory || !scope.runtime.readAcceptedCommandInput) return missing();
    const canonicalId = scope.runtime.getInternalSessionId(sessionId) ?? sessionId;
    const input =
      source === 'restored'
        ? restoredInput(canonicalId, messageId)
        : await scope.runtime.readAcceptedCommandInput(scope.directory, canonicalId, messageId);
    if (!input) return missing();
    const response: HistoryRead = { messages: [], packageCommandRetry: input };
    return c.json(response);
  } catch {
    return problem(c, 'temporarily_unavailable');
  }
}

function restoredInput(sessionId: string, messageId: string): HistoryRead['packageCommandRetry'] {
  const row = getMessageQueueStore()?.getRestoredCommand(queueKeyOf(sessionId), messageId);
  if (!row) return;
  const { name, reference, attachments } = row.packageCommand;
  return { content: row.content, name, reference, ...(attachments && { attachments }) };
}
