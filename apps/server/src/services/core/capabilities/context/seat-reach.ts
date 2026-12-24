/**
 * A seat-bound caller's reach, held inside the registry's one gate (spec
 * `send-to-an-agent` §8.7, DOR-5325), so every door that runs a capability
 * answers alike: its own REST path, `POST /api/capabilities/:id/invoke` and
 * the outside MCP server.
 *
 * Only a call whose context carries a `seatScope` is checked: a program key
 * with `own` reach, or a peer on `/mcp`. A chat capability that reads one chat
 * runs only for a chat seated under the caller, and every other chat answers
 * as one that does not exist; a person-only chat capability refuses. What the
 * table says is `lib/program-reach/chat-doors.ts`.
 *
 * @module services/core/capabilities/context/seat-reach
 */
import { CHAT_CAPABILITIES } from '../../../../lib/program-reach/chat-doors.js';
import { holdsSeat, type SeatScope } from '../../../../lib/program-reach/program-reach.js';
import { CapabilityToolError } from '../mcp-envelope.js';

/** A chat the caller may not reach answers as one that does not exist. */
const NO_SUCH_CHAT = { error: 'No session with that id could be read.', code: 'NOT_FOUND' };

/** What a person-only chat capability tells a seat-bound caller. */
const PERSON_ONLY = {
  error: 'Only the person can read this. This key reaches its own chats only.',
  code: 'person_only',
};

/**
 * Refuse a chat capability past a seat-bound caller's seats.
 *
 * @param id - The capability id.
 * @param input - The call's input, for the chat it names.
 * @param scope - Whose seats bound the caller, when any do.
 * @throws A {@link CapabilityToolError}: `NOT_FOUND` for a chat not seated
 *   under the caller, `person_only` for a person-only chat capability.
 */
export function assertSeatReach(id: string, input: unknown, scope: SeatScope | undefined): void {
  if (!scope) return;
  const answer = CHAT_CAPABILITIES[id];
  if (answer === undefined) return;
  if (answer === 'person') throw new CapabilityToolError(PERSON_ONLY);
  const chatId = (input as Record<string, unknown> | null | undefined)?.[answer.seat];
  if (answer.ifNamed && chatId === undefined) return;
  if (typeof chatId === 'string' && holdsSeat(scope, chatId)) return;
  throw new CapabilityToolError(NO_SUCH_CHAT);
}
