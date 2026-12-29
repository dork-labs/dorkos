/**
 * How a file write on the capability mount refuses, so its answer is the hand
 * route's and its trail holds no more than the hand route's did.
 *
 * The capability registry copies a thrown error's `message` into the audit row
 * it writes for the call, and a room refusal's message can name a file, a
 * folder on this computer or somebody's words. So a refusal leaves the handler
 * inside a {@link RoomWriteRefusal}, whose message is only the code; the room
 * routes' answer (`routes/room-error-response.ts`) opens it and words the
 * refusal exactly as before. Anything else that was thrown leaves as an error
 * naming the capability and the failure's class, never its message.
 *
 * @module services/rooms/repo/room-write-refusals
 */
import { ROOM_FILE_CHANGED_CODE, type RoomFileConflict } from '@dorkos/shared/room-files';
import type { RoomRepoSidecar } from '@dorkos/shared/room-repo';
import { RoomError } from '../room-errors.js';

/**
 * A file change that lost the race: a path it touches changed after the person
 * read it. Not a `RoomError`, because it is the one refusal that carries what
 * the reload / keep-mine choice is drawn from.
 */
export class RoomFileChangedError extends Error {
  /** The room's own spelling of the code, as an audit row records a refusal's. */
  readonly code = 'FILE_CHANGED';

  /**
   * Refuse a change over what moved.
   *
   * @param conflict - The commit `main` is at now, and who last touched the path.
   * @param message - The sentence the person reads.
   */
  constructor(
    readonly conflict: RoomFileConflict,
    message: string
  ) {
    super(message);
    this.name = 'RoomFileChangedError';
  }
}

/**
 * A room that already has files: the one other refusal with something to carry, the files it has, so
 * a caller that lost the answer to its first call can carry on with the second.
 */
export class RoomRepoExistsError extends Error {
  /** The room's own spelling of the code, as an audit row records a refusal's. */
  readonly code = 'ROOM_REPO_EXISTS';

  /**
   * Refuse to set the files up twice.
   *
   * @param repo - The files the room already has.
   */
  constructor(readonly repo: RoomRepoSidecar) {
    super('This room already has files of its own.');
    this.name = 'RoomRepoExistsError';
  }
}

/** A room's refusal of a file write, its message only the code. */
export class RoomWriteRefusal extends Error {
  /**
   * Carry a refusal out of the handler.
   *
   * @param refusal - The refusal the room routes word.
   */
  constructor(readonly refusal: RoomError | RoomFileChangedError | RoomRepoExistsError) {
    super(refusal instanceof RoomFileChangedError ? ROOM_FILE_CHANGED_CODE : refusal.code);
    this.name = 'RoomWriteRefusal';
  }
}

/**
 * Run one file write and let only a safe error out: a refusal as a
 * {@link RoomWriteRefusal}, anything else as an error naming the capability and
 * the failure's class.
 *
 * @param id - The capability.
 * @param run - The write.
 * @returns What the write answered.
 */
export async function refusingSafely<T>(id: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (
      err instanceof RoomError ||
      err instanceof RoomFileChangedError ||
      err instanceof RoomRepoExistsError
    ) {
      throw new RoomWriteRefusal(err);
    }
    // eslint-disable-next-line preserve-caught-error -- the cause can name a file or a folder here.
    throw new Error(`${id} failed: ${err instanceof Error ? err.name : typeof err}`);
  }
}
