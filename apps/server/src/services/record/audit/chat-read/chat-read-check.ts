/**
 * The home's check before a kit tool that names a chat runs (spec
 * `computer-side-starts-alone` §5.9): a caller that may not read the chat is
 * told it does not exist, the same answer as the session routes (spec
 * `audit-trail` §3.4), so a private chat's existence is not confirmed. It
 * runs on the home, so the computer-side handler never reads who may see what.
 *
 * @module services/record/audit/chat-read/chat-read-check
 */
import { CapabilityToolError } from '../../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../../core/capabilities/registry.js';
import { readerFor } from '../audit-capabilities.js';
import { auditTrail } from '../audit-trail.js';
import { readableSessionIds } from '../session-visibility.js';

/**
 * Whether the caller may read each of these chats.
 *
 * @param context - Who is calling.
 * @param sessionIds - The chats to ask about.
 */
export function chatsCallerReads(
  context: CapabilityHandlerContext,
  sessionIds: readonly string[]
): ReadonlySet<string> {
  const reader = readerFor({ accounts: auditTrail()?.accounts }, context);
  return readableSessionIds(reader, sessionIds);
}

/**
 * Build the refusal check for one family of tools, with its own code.
 *
 * @param code - The refusal's code, e.g. `DIFF_SESSION_NOT_FOUND`.
 */
export function chatReadCheck(code: string) {
  return (_deps: unknown, input: unknown, context: CapabilityHandlerContext): void => {
    const { sessionId } = input as { sessionId: string };
    if (chatsCallerReads(context, [sessionId]).has(sessionId)) return;
    throw new CapabilityToolError({ error: 'No chat with that id.', code });
  };
}

/**
 * The home's filter for `workspaces.list` (ruling 2a): the handler returns
 * every chat attached to each workspace, and the caller keeps only those it may
 * read, so an agent never learns a person's chat id or title from a workspace.
 *
 * @param output - What the handler returned.
 * @param context - Who is calling.
 */
export function workspaceChatsFilter(output: unknown, context: CapabilityHandlerContext): unknown {
  const { workspaces } = output as { workspaces: { sessions: { sessionId: string }[] }[] };
  const readable = chatsCallerReads(
    context,
    workspaces.flatMap((workspace) => workspace.sessions.map((s) => s.sessionId))
  );
  return {
    workspaces: workspaces.map((workspace) => ({
      ...workspace,
      sessions: workspace.sessions.filter((s) => readable.has(s.sessionId)),
    })),
  };
}
