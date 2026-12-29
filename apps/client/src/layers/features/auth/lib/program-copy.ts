/**
 * The words the Programs section uses (DOR-5313): a level's name and what it
 * does, what a program may read, and what a change would give it.
 *
 * The level names are `PROGRAM_LEVELS`' keys, which are the agent Files &
 * commands picker's stops word for word, plus "Read only". Ask first and Act
 * use the picker's own promise (`CANONICAL_TRUST_STOPS`).
 *
 * @module features/auth/lib/program-copy
 */
import {
  PROGRAM_LEVELS,
  programGains,
  programLevelName,
  type ProgramGain,
  type ProgramLevel,
  type ProgramLevelName,
  type ProgramReach,
  type ProgramView,
} from '@dorkos/shared/program-schemas';
import type { PermissionStop } from '@dorkos/shared/agent-runtime';
import { CANONICAL_TRUST_STOPS } from '@/layers/shared/ui';

/** The four levels, lowest first. */
export const PROGRAM_LEVEL_NAMES = Object.keys(PROGRAM_LEVELS) as ProgramLevelName[];

/** The picker's own promise for one of its stops. */
function stopPromise(stop: PermissionStop): string {
  return CANONICAL_TRUST_STOPS.find((mode) => mode.stop === stop)?.promise ?? '';
}

/**
 * What each level lets a program do, in one line: the picker's promise for Ask
 * first and Act, and a program's own for the other two. A map over every name, so a level
 * added or renamed fails to compile here rather than showing nothing.
 */
const LEVEL_PROMISES: Record<ProgramLevelName, string> = {
  'Read only':
    'In chats, it reads and answers, and any change waits for you. Through MCP and dorkos call, it can only read.',
  'Ask first': stopPromise('ask'),
  Act: stopPromise('act'),
  // Not the picker's promise: a key is no agent, so there a delete still asks (`resolvePermission`).
  'Full autonomy':
    'Works on its own. Through MCP and dorkos call, it still asks for risky steps, like deleting a schedule.',
};

/**
 * What a level lets a program do, in one line.
 *
 * @param name - A level's name.
 */
export function levelPromise(name: ProgramLevelName): string {
  return LEVEL_PROMISES[name];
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

/**
 * When a program's key stops working, as its row says it: "Expires <date>",
 * "Expired <date>" once it has, or `null` for a key that never expires (or a
 * value that doesn't parse as a time).
 *
 * @param expiresAt - The key's expiry, ISO 8601, or null.
 * @param now - The clock; the real one by default.
 */
export function expiryText(expiresAt: string | null, now: number = Date.now()): string | null {
  const at = expiresAt === null ? Number.NaN : Date.parse(expiresAt);
  if (Number.isNaN(at)) return null;
  const date = new Date(at).toLocaleDateString();
  return at <= now ? `Expired ${date}` : `Expires ${date}`;
}

/** A change the sheet would save: only the fields it changes. */
export interface ProgramChange {
  name?: string;
  level?: ProgramLevel | null;
  wordsTrusted?: boolean;
  reach?: ProgramReach;
  files?: boolean;
}

/**
 * What a change gives a program that it doesn't have now, in plain words: the
 * server's own list (`programGains`), which decides "Confirm it's you".
 *
 * @param program - The program as it is.
 * @param change - The change asked for.
 */
export function gainTexts(program: ProgramView, change: ProgramChange): string[] {
  const words: Record<ProgramGain, string> = {
    level: `Works at the ${programLevelName(change.level ?? null)} level`,
    wordsTrusted: 'Its messages count as yours',
    reach: 'Reads every chat',
    files: 'Opens files on this computer',
  };
  return programGains(program, change).map((gain) => words[gain]);
}
