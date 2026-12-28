/**
 * The owner's notices about Files on this computer, the switch that gives a
 * program files.
 *
 * A program whose switch was never set (null in the store, which reads as off)
 * is one from before the switch. The owner hears of it in one of two ways:
 *
 * - One that reads all chats is named in a standing notice until its switch is
 *   set. Full autonomy includes files, so a program at Full is not named while
 *   it stays there.
 * - One set to Its own chats has no switch to set. If its level is above Read
 *   only, the owner is told once that it can't add agents, and the switch is
 *   stored off, so it is never said again.
 *
 * The command line's saved key is left out of both: at this computer its files
 * work, and nothing about it is there to set.
 *
 * @module services/core/auth/programs/files-notice
 */
import type { Db } from '@dorkos/db';
import { fullIncludesFiles, programLevelName } from '@dorkos/shared/program-schemas';

import { namesOf, syncStandingNotice, type ProgramsNoticePort } from './carried-over-notice.js';
import { filesUnsetPrograms, storeFilesOff } from './program-store.js';

/** The notification service's half of both notices, handed in at boot. */
export interface FilesNoticePort {
  /** The standing notice, for programs that read all chats. */
  readonly allChats: ProgramsNoticePort;
  /** Say the one-time notice, for programs set to Its own chats. */
  ownChats(notice: { names: string[]; total: number; since: string }): Promise<unknown>;
}

/**
 * Raise or close the standing notice for programs that read all chats.
 *
 * @param db - The server's database.
 * @param ownerId - The install owner's account id; with none, no program is the owner's.
 * @param savedKeyId - The command line's saved key, left out.
 * @param port - The notification service's half.
 */
export function syncFilesNotice(
  db: Db,
  ownerId: string | undefined,
  savedKeyId: string | undefined,
  port: ProgramsNoticePort
): 'raised' | 'resolved' | 'unchanged' {
  const left = filesUnsetPrograms(db, ownerId, 'all').filter(
    (program) => program.programId !== savedKeyId && !fullIncludesFiles(program)
  );
  return syncStandingNotice(left, port);
}

/**
 * Say the one-time notice for programs set to Its own chats, then store their
 * switch as off. Stored only after it is said, so a stop in between says it
 * again rather than never.
 *
 * @param db - The server's database.
 * @param ownerId - The install owner's account id; with none, no program is the owner's.
 * @param savedKeyId - The command line's saved key, left out of the names.
 * @param port - The notification service's half.
 */
export async function tellOwnChatsFiles(
  db: Db,
  ownerId: string | undefined,
  savedKeyId: string | undefined,
  port: FilesNoticePort
): Promise<void> {
  const unset = filesUnsetPrograms(db, ownerId, 'own');
  const told = unset.filter(
    (program) => program.programId !== savedKeyId && programLevelName(program.level) !== 'Read only'
  );
  if (told.length > 0) {
    await port.ownChats({ ...namesOf(told), since: new Date().toISOString() });
  }
  storeFilesOff(
    db,
    unset.map((program) => program.programId)
  );
}
