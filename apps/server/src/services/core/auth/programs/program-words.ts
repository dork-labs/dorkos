/**
 * What the owner reads about a change to a program: the lines on the "Confirm
 * it's you" sheet, and the fields the audit log keeps. Never a key.
 *
 * @module services/core/auth/programs/program-words
 */
import type { AuditChange } from '@dorkos/shared/audit-schemas';
import {
  PROGRAM_NAME_MAX,
  fullIncludesFiles,
  programGains,
  programLevelName,
  type ProgramGain,
} from '@dorkos/shared/program-schemas';
import { sanitizeIdentity } from '@dorkos/shared/untrusted-text';

import type { ProgramChange, StoredProgram } from './program-store.js';

/** What Files on this computer lets a program do, after "Let {name}" or "It can". */
const FILES_TEXT = 'read files, add agents, and start chats in any folder DorkOS can open';

/** The fields the audit log keeps, in the order it lists them. */
const AUDITED = ['name', 'level', 'wordsTrusted', 'reach', 'files'] as const;

/**
 * A name as the sheet and the audit show it: control and direction characters
 * removed, so a name made through any door can't reorder the line it sits in.
 *
 * @param name - The name as stored or asked for.
 */
export function shownName(name: string): string {
  return sanitizeIdentity(name, PROGRAM_NAME_MAX) ?? 'Program';
}

/**
 * A change as a list of fields for the audit log: never a key.
 *
 * @param before - The program before the change; none for a new one.
 * @param change - What changed.
 */
export function auditChange(
  before: StoredProgram | undefined,
  change: ProgramChange
): AuditChange[] {
  return AUDITED.flatMap((field) => {
    const after = change[field];
    if (after === undefined) return [];
    return [{ field, ...(before ? { before: before[field] } : {}), after }];
  });
}

/**
 * The sheet's quiet lines: what the program would be, in plain words, its
 * level by the name an agent's Files & commands picker gives it.
 *
 * @param change - The fields to say.
 * @param after - The program's level and reach once the change is made.
 */
export function sheetNotes(
  change: ProgramChange,
  after: Pick<StoredProgram, 'level' | 'reach'> = {
    level: change.level ?? null,
    reach: change.reach ?? 'own',
  }
): string[] {
  const notes: string[] = [];
  if (change.level !== undefined) notes.push(`Level: ${programLevelName(change.level)}.`);
  if (change.wordsTrusted !== undefined) {
    notes.push(
      change.wordsTrusted ? 'Its messages count as yours.' : 'Its messages show as a program’s.'
    );
  }
  if (change.reach !== undefined) {
    notes.push(change.reach === 'all' ? 'It can read every chat.' : 'It reads only its own chats.');
  }
  if (fullIncludesFiles(after)) notes.push('Full autonomy includes files.');
  else if (change.files === true) notes.push(`It can ${FILES_TEXT}.`);
  return notes;
}

/** What each gain lets a program do, as the sheet's line says it. */
function gainText(gain: ProgramGain, change: ProgramChange): string {
  switch (gain) {
    case 'level':
      return `work at the ${programLevelName(change.level ?? null)} level`;
    case 'wordsTrusted':
      return 'count its messages as yours';
    case 'reach':
      return 'read every chat';
    case 'files':
      return FILES_TEXT;
  }
}

/**
 * The sheet's line for an update that gives more: the one thing it gives, or,
 * for several, that it gives more, with the notes saying what.
 *
 * @param stored - The program as stored now.
 * @param change - The change asked for.
 */
export function updateReason(stored: StoredProgram, change: ProgramChange): string {
  const gains = programGains(stored, change);
  const name = shownName(stored.name);
  return gains.length === 1
    ? `Let ${name} ${gainText(gains[0]!, change)}.`
    : `Give ${name} more power.`;
}

/**
 * The quiet lines under {@link updateReason}. When reading every chat or having
 * files is the one thing gained, that line already says it, so no note repeats it.
 *
 * @param stored - The program as stored now.
 * @param change - The change asked for.
 */
export function updateNotes(stored: StoredProgram, change: ProgramChange): string[] {
  const only = programGains(stored, change).join();
  const said = only === 'reach' || only === 'files' ? { ...change, [only]: undefined } : change;
  return sheetNotes(said, {
    level: change.level === undefined ? stored.level : change.level,
    reach: change.reach ?? stored.reach,
  });
}
