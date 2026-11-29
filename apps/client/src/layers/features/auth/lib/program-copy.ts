/**
 * The words the Programs section uses (DOR-5313): a level's name and what it
 * does, what a program may read, and what a change would give it.
 *
 * The level names are `PROGRAM_LEVELS`' keys, which are the agent Files &
 * commands picker's stops word for word, plus "Read only"; what each does is
 * the picker's own promise (`CANONICAL_TRUST_STOPS`), so the two never word a
 * level two ways.
 *
 * @module features/auth/lib/program-copy
 */
import {
  PROGRAM_LEVELS,
  programLevelName,
  type ProgramLevel,
  type ProgramLevelName,
  type ProgramReach,
  type ProgramView,
} from '@dorkos/shared/program-schemas';
import { isNoLooserThan } from '@dorkos/shared/permission-semantics';
import { CANONICAL_TRUST_STOPS, stopLabel } from '@/layers/shared/ui';

/** The four levels, lowest first. */
export const PROGRAM_LEVEL_NAMES = Object.keys(PROGRAM_LEVELS) as ProgramLevelName[];

/**
 * What a level lets a program do, in one line: the picker's promise for its
 * three stops, and the lowest level's own.
 *
 * @param name - A level's name.
 */
export function levelPromise(name: ProgramLevelName): string {
  if (name === 'Read only') return 'Reads and answers. Every change waits for you.';
  const stop = CANONICAL_TRUST_STOPS.find((mode) => stopLabel(mode.stop) === name);
  return stop?.promise ?? '';
}

/**
 * A level by its name, `null` for the lowest, as the server stores it.
 *
 * @param name - A level's name.
 */
export function levelOfName(name: ProgramLevelName): ProgramLevel | null {
  return name === 'Read only' ? null : PROGRAM_LEVELS[name];
}

/**
 * What a program may read, as its row says it.
 *
 * @param program - The program.
 */
export function reachText(program: Pick<ProgramView, 'reach' | 'carriedOver'>): string {
  if (program.reach === 'own') return 'Own chats';
  return program.carriedOver ? 'All chats (carried over)' : 'All chats';
}

/** A change the sheet would save: only the fields it changes. */
export interface ProgramChange {
  name?: string;
  level?: ProgramLevel | null;
  wordsTrusted?: boolean;
  reach?: ProgramReach;
}

/**
 * What a change gives a program that it doesn't have now, in plain words:
 * the same three gains the server holds for "Confirm it's you".
 *
 * @param program - The program as it is.
 * @param change - The change asked for.
 */
export function gainsOf(program: ProgramView, change: ProgramChange): string[] {
  const gains: string[] = [];
  const lowest = PROGRAM_LEVELS['Read only'];
  if (
    change.level !== undefined &&
    !isNoLooserThan(program.level ?? lowest, change.level ?? lowest)
  ) {
    gains.push(`Works at the ${programLevelName(change.level)} level`);
  }
  if (change.wordsTrusted === true && !program.wordsTrusted) {
    gains.push('Its messages count as yours');
  }
  if (change.reach === 'all' && program.reach === 'own') gains.push('Reads every chat');
  return gains;
}
