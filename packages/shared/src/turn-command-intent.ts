/**
 * What a turn says: words, or a command intent (spec `space-computer-contract`
 * §17.1 item 4, W9, DOR-5296). A person's `/compact` starts through the turn
 * port like a typed message, with the same origin and so the same trust and
 * marks; what makes it a command is {@link TurnCommandIntentSchema} on the
 * start, never a new origin.
 *
 * Kept in its own file so `turn-port.ts` does not grow: it spreads
 * {@link turnWordsFields} into its caller fields and checks each start with
 * {@link checkTurnWords}.
 *
 * @module shared/turn-command-intent
 */
import { z } from 'zod';
import { RelayMessageContentSchema } from './session-relay.js';
import type { ChatBox } from './turn-chat-box.js';
import type { TurnOrigin } from './turn-origin.js';

/**
 * A runtime-fulfilled command intent a turn runs instead of words: its id
 * (today only `compact`) and the instructions typed after the token
 * (`/compact focus on the API changes`), which a runtime that takes none
 * ignores. Plain data, like every value on the port.
 */
export const TurnCommandIntentSchema = z.strictObject({
  id: z.enum(['compact']),
  instructions: RelayMessageContentSchema.optional(),
});

/** A command intent on a start. See {@link TurnCommandIntentSchema}. */
export type TurnCommandIntent = z.infer<typeof TurnCommandIntentSchema>;

/**
 * The start's words fields, spread into both faces' inputs. Exactly one is
 * present; {@link checkTurnWords} refuses a start with neither or both.
 */
export const turnWordsFields = {
  /**
   * The words, inline, as `turn.start` carries them: never empty, at most
   * `SESSION_RELAY_MAX_MESSAGE_LENGTH` (200,000) characters. Longer is
   * refused at parse, naming the cap, before anything is saved. Absent only
   * when the start carries a {@link TurnCommandIntentSchema}.
   */
  content: RelayMessageContentSchema.optional(),
  /**
   * A command intent the turn runs instead of words. It never waits in a
   * person's composer: a busy chat holds it rowless, or refuses it when its
   * caller sets `endIfBusy`, and its caller takes it back at its own bound.
   */
  commandIntent: TurnCommandIntentSchema.optional(),
};

/**
 * Refuse a start that carries neither words nor a command intent, or both.
 * Pass to `.superRefine`.
 *
 * @param start - The parsed start's words fields.
 * @param ctx - Zod's refinement context.
 */
export function checkTurnWords(
  start: { content?: string | undefined; commandIntent?: TurnCommandIntent | undefined },
  ctx: z.RefinementCtx
): void {
  if ((start.content === undefined) === (start.commandIntent === undefined)) {
    ctx.addIssue({
      code: 'custom',
      message: 'A start carries words or a command intent, exactly one',
      path: ['content'],
    });
  }
}

/**
 * Whether a turn's words wait as a queue row a person can see, edit, reorder
 * and remove (spec §3.5): a person's own message, another chat's message, a
 * mini app's message to an agent (`ctx.agent.send`), a watcher's wake (spec
 * `one-wake-and-watchers` §5.4), a direct send (`direct-send`), or an agent's
 * message sent by the chat box (an `agent-launch` start that carries `chatBox`, T6c,
 * §3.8). Every other start's words stay at their source (a room entry, a
 * wake, a heartbeat raise, a spin-off's prompt) and wait on the space side
 * until the chat is free. On a Mac, a run whose words wait in the composer
 * skips admission's chat-busy check and is queued as a row; any other run is
 * handed over only when no live run holds its chat, and the computer face
 * refuses it `chat_busy` otherwise. It reads the start, not the origin alone.
 *
 * A run with a deadline (`notAfter`) never waits as a row, whatever its
 * origin: a row never expires by the clock (ADR `260811-184735`), so a
 * caller that asked not to run late (a widget click, T7) waits at its source.
 * A protected source's start (`protectedWords`, T11b) never does either, nor
 * does a command intent (a `/compact` is not words a person would edit).
 *
 * @param start - The start: origin, chat box, deadline, protection, command intent.
 * @returns True when the words wait in the composer.
 */
export function wordsWaitInComposer(start: {
  origin: TurnOrigin;
  chatBox?: ChatBox | undefined;
  notAfter?: number | null | undefined;
  protectedWords?: true | undefined;
  commandIntent?: unknown;
}): boolean {
  const { origin, notAfter } = start;
  if ((notAfter ?? start.protectedWords ?? start.commandIntent) != null) return false;
  return (
    origin.kind === 'interactive' ||
    origin.kind === 'session-relay' ||
    origin.kind === 'direct-send' ||
    origin.kind === 'chat-message' ||
    origin.kind === 'extension-message' ||
    origin.kind === 'watcher-wake' ||
    (origin.kind === 'agent-launch' && start.chatBox !== undefined)
  );
}

/**
 * A start's words, for a path that launches only words. A start carrying a
 * command intent never reaches such a path: the space face refuses one that
 * names a room, a source or protection at `start()`, and the computer face
 * runs every other on the intent's own launch. A throw here is that rule
 * broken, never a silent empty message.
 *
 * @param start - A parsed start.
 * @throws When the start carries a command intent instead of words.
 */
export function startWords(start: { content?: string | undefined }): string {
  if (start.content === undefined) throw new Error('A command intent does not launch as words');
  return start.content;
}
