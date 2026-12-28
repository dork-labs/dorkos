/**
 * The `replyTo` argument of `post_to_room`, kept apart from the capability file
 * so what it says can grow without that file growing.
 *
 * **Leaving it out is the usual case, and it answers where the agent was asked**
 * (FB-63): `RoomPosting.postFromTool` lands a post with no `replyTo` in the
 * thread of the message the turn is answering, and reads a reply it names as
 * that reply's thread. The description says so because an agent that believes
 * it must name the thread will name the reply it was handed, and that used to
 * be refused.
 */
import { z } from 'zod';

/** The schema for `post_to_room`'s `replyTo`. */
export const POST_REPLY_TO_INPUT = z
  .string()
  .optional()
  .describe(
    'Reply inside a thread: the entryId the thread hangs off, or any reply in it. ' +
      'Leave it out to answer where you were asked: in a thread when a thread ' +
      'message started your turn here, at the top level otherwise.'
  );

/**
 * The end of `post_to_room`'s description (DOR-3449): it names the field, so an
 * agent never reads `posted: false` alone as a refusal and retries.
 */
export const POST_HANDED_OFF_NOTE =
  'posted:false with handedOff:true means it was passed to your seat in that room, not ' +
  "refused. Don't retry; check how it went with the check-a-hand-off tool, by its handoffId.";

/** The unchanged word-for-word handoff option, kept beside the other room-post arguments. */
export const POST_VERBATIM_INPUT = z
  .boolean()
  .optional()
  .describe(
    'From a chat that is not your own chat in that room: ask that chat to post your words ' +
      'exactly as written, or not at all.'
  );

/** `post_to_room`'s `roomId`: which room. */
export const POST_ROOM_INPUT = z
  .string()
  .describe(
    'The room to post in, by its id — not its #name. Inside a room turn your room ' +
      'context names it. You must be a member of it.'
  );

/** `post_to_room`'s `confirm`: post although the room moved on. */
export const POST_CONFIRM_INPUT = z
  .boolean()
  .optional()
  .describe(
    'Post even though messages arrived since you last read the room. Set it only after ' +
      'a post came back unposted with those messages and yours still fits.'
  );
