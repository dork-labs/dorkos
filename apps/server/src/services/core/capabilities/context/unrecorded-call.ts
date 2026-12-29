/**
 * A person's own successful call that leaves no audit row (`personCallsUnrecorded`): for a signal
 * an app window sends by itself, many times a minute, or a message whose room keeps it, where the
 * hand route wrote none.
 *
 * The registry reports every `act` call for the audit log. This is the one way past that, and it
 * is narrow on purpose:
 *
 * - **A closed list.** {@link UNRECORDED_CAPABILITY_IDS} names the capabilities that may declare it,
 *   and compose refuses any other (`declarations/narrow-declarations.ts`).
 * - **Only a caller the server named a person** (`context.caller`, `context/caller.ts`). A caller
 *   nobody could name is recorded, and so is an agent, a program's key, an approval's retry and a
 *   call from any MCP server.
 * - **Only a call that ran.** A refused or failed one is recorded as it always was.
 *
 * It takes away the capability's own row and nothing else: what the handler records itself stays,
 * and a request that recorded nothing still meets the request fallback
 * (`middleware/audit-request-fallback.ts`), which decides by its path.
 *
 * @module services/core/capabilities/context/unrecorded-call
 */
import type { CapabilityHandlerContext, CapabilityInvocationContext } from '../registry.js';
import type { CapabilityDefinition } from '../capability-definition.js';
import { roomAuthorRefusalOf } from './room-author.js';

/**
 * The only capabilities that may declare `personCallsUnrecorded`; each id joins with its route,
 * in a reviewed edit. Talking in a room: the room's own log is the record of it. Sending a chat a
 * message, or changing one that waits on it: the chat shows what runs. What a page reported: the
 * app's window hands it in by itself, many times a minute. Talking in a space, and marking what
 * was read there: the space keeps both.
 */
export const UNRECORDED_CAPABILITY_IDS: ReadonlySet<string> = new Set<string>([
  'spaces.post_message',
  'spaces.set_read_cursor',
  'rooms.post_message',
  'rooms.reply_in_thread',
  'rooms.toggle_reaction',
  'sessions.send_message',
  'sessions.update_queued_message',
  'sessions.remove_queued_message',
  'sessions.hand_in_page_captures',
  'sessions.hand_in_browser_result',
]);

/**
 * Whether one call leaves no row. Every doubt answers no.
 *
 * @param capability - The capability that ran.
 * @param context - The context its handler was invoked with.
 * @param supplied - What the door handed the registry.
 * @param ok - Whether the handler completed without throwing.
 */
export function leavesNoAuditRow(
  capability: CapabilityDefinition,
  context: CapabilityHandlerContext,
  supplied: CapabilityInvocationContext,
  ok: boolean
): boolean {
  if (!ok || !capability.personCallsUnrecorded) return false;
  if (capability.tier !== 'act' || !UNRECORDED_CAPABILITY_IDS.has(capability.id)) return false;
  if (context.caller?.kind !== 'person') return false;
  // Said again beside the caller, so a context put together by hand cannot mix the two.
  if (context.identity || context.agentIdentityPresented || context.mcpServer) return false;
  if (supplied.keyWrites || context.member === 'outside') return false;
  // A call somebody said yes to keeps the row that names the yes.
  if (context.approval && context.approval.via !== 'permission') return false;
  // The door answers a room author refusal whatever the handler made of it, so it was refused.
  return !(
    context.roomAuthor &&
    supplied.roomAuthorPass &&
    roomAuthorRefusalOf(supplied.roomAuthorPass) !== undefined
  );
}
