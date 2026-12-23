/**
 * The space face's door (spec `turns-survive-restarts` §3.1): the checks a
 * start meets before anything is saved, each refused with the plain sentence
 * the caller shows. Kept apart from `turn-port.ts` so the face does not grow.
 *
 * @module services/runs/intents/start-door
 */
import { RunIdSchema, StartTurnInputSchema, type StartTurnInput } from '@dorkos/shared/turn-port';
import { SESSION_RELAY_MAX_MESSAGE_LENGTH } from '@dorkos/shared/session-relay';

/** Why the space face refused a start before saving anything. */
type SpaceRefusalReason =
  'content_too_long' | 'invalid_input' | 'invalid_agent_path' | 'agent_paused';

/** A start refused at `start()`: nothing was saved. */
export class TurnStartRefusedError extends Error {
  /**
   * Refuse a start.
   *
   * @param reason - Which check refused it.
   * @param message - The plain sentence a caller shows.
   */
  constructor(
    readonly reason: SpaceRefusalReason,
    message: string
  ) {
    super(message);
    this.name = 'TurnStartRefusedError';
  }
}

/**
 * Parse a start and meet the checks that need nothing but the start: its
 * shape, its words' length, the run id a caller minted, which starts may end
 * when their chat is busy, and where a command intent may run.
 *
 * @param input - The start, as a caller passed it.
 * @param runId - The run id the caller minted, when it did.
 * @returns The parsed start.
 * @throws {TurnStartRefusedError} When a check refuses it.
 */
export function startPassingDoor(input: StartTurnInput, runId: string | undefined): StartTurnInput {
  const parsed = StartTurnInputSchema.safeParse(input);
  if (!parsed.success) {
    const tooLong =
      typeof input?.content === 'string' && input.content.length > SESSION_RELAY_MAX_MESSAGE_LENGTH;
    throw tooLong
      ? new TurnStartRefusedError(
          'content_too_long',
          `Keep the message under ${SESSION_RELAY_MAX_MESSAGE_LENGTH.toLocaleString('en-US')} characters.`
        )
      : new TurnStartRefusedError(
          'invalid_input',
          `The turn could not be started: ${parsed.error.issues[0]?.message ?? 'bad input'}.`
        );
  }
  const start = parsed.data;
  if (runId !== undefined && !RunIdSchema.safeParse(runId).success) {
    throw new TurnStartRefusedError('invalid_input', 'The turn could not be started: bad run id.');
  }
  // A room's turn and a command intent end, refused, on a busy chat; any other start waits.
  const roomStart = start.origin.kind === 'room';
  const mayEndIfBusy = roomStart || start.commandIntent !== undefined;
  if ((start.endIfBusy && !mayEndIfBusy) || (start.room && !roomStart)) {
    throw new TurnStartRefusedError(
      'invalid_input',
      'The turn could not be started: only a room’s turn or a command ends when its chat is busy.'
    );
  }
  // A command intent's instructions are held in this process (W9): it keeps
  // nothing at a source, and no room or protected launch runs one.
  if (start.commandIntent && (start.room || start.sourceRef || start.protectedWords)) {
    throw new TurnStartRefusedError(
      'invalid_input',
      'The turn could not be started: a command intent runs only in a chat of its own.'
    );
  }
  // A busy chat refuses a command intent rather than queueing it: it is not
  // words a person would find waiting, and its asker is still listening.
  return start.commandIntent ? { ...start, endIfBusy: true } : start;
}
