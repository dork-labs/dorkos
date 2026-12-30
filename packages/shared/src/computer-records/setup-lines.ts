/**
 * What a computer reports about its own disk, with no run: an agent's own
 * folder changed, the Full preset let an installed package's commands run or
 * held them back, or records it could not save were lost. Each names its facts from closed
 * lists, file names and counts; its home finds the agent and writes every word.
 *
 * None needs a live run, because none happens in one: a change can be found at
 * a launch, a package is set up outside any chat, and records are lost across
 * several runs.
 *
 * @module shared/computer-records/setup-lines
 */
import { z } from 'zod';
import { RelayAgentIdSchema } from '../session-relay.js';
import {
  ComputerTimeSchema,
  RecordChatIdSchema,
  RecordPathSchema,
  ShortTextSchema,
} from './base.js';

/** The parts of an agent's folder whose changes are reported, and no others. */
const SETUP_PARTS: ReadonlySet<string> = new Set(['.claude', '.agents', '.mcp.json']);

/** The most file names one record carries; the rest are only counted. */
export const SETUP_FILES_MAX = 50;

/** The most characters of one file name. */
const SETUP_FILE_CHARS = 300;

/** The highest count a record carries. */
const COUNT_MAX = 1_000_000;

/** One part of a path a line may show: no spaces, so it can never read as a sentence. */
const PLAIN_PART = /^[A-Za-z0-9._-]{1,64}$/u;

/**
 * A changed file's name as a line may show it, or `undefined` when it may not
 * be shown and is only counted: relative, inside the reported parts of the
 * folder, not too long, and every part of it plain, with no `..`. Whoever
 * makes a file picks its name, so a name is never a place to put words. Both
 * ends hold each name to it: the computer before it sends, the home before it
 * writes.
 *
 * @param name - The path, relative to the agent's folder.
 */
export function shownSetupFile(name: string): string | undefined {
  const shown = name.replaceAll('\\', '/');
  if (shown.length > SETUP_FILE_CHARS) return undefined;
  const parts = shown.split('/');
  if (!SETUP_PARTS.has(parts[0]!)) return undefined;
  return parts.every((part) => PLAIN_PART.test(part) && part !== '.' && part !== '..')
    ? shown
    : undefined;
}

/**
 * A count as a record may carry it.
 *
 * @param count - How many there were.
 */
export function recordCount(count: number): number {
  return Math.min(Math.max(0, Math.trunc(count)), COUNT_MAX);
}

/** Always the computer itself: its home decides which agent a line names, never a person. */
const byTheComputer = {
  actor: z.strictObject({ kind: z.literal('runtime'), runtime: z.literal('dorkos') }),
  at: ComputerTimeSchema,
  /** Never set: it belongs to no run. */
  runId: z.undefined().optional(),
};

/** A change to an agent's own folder on another computer. */
export const OwnFolderChangedRecordSchema = z.strictObject({
  kind: z.literal('own_folder_changed'),
  ...byTheComputer,
  /** The chat the change was found in, when it was found in one. */
  chatId: RecordChatIdSchema.optional(),
  /** Whose folder the computer says it is: named only when its home placed that agent there. */
  agentId: RelayAgentIdSchema.optional(),
  /** How it was found: by a turn's end, by a launch, since an earlier run, or a first look. */
  found: z.enum(['in-turn', 'before-turn', 'while-off', 'first-look']),
  files: z.array(z.string().max(SETUP_FILE_CHARS)).max(SETUP_FILES_MAX),
  /** Every changed file, the ones not named included. */
  count: z.number().int().min(0).max(COUNT_MAX),
});

/** An installed package's commands the Full preset let run, or held back, on another computer. */
export const PackageHooksRecordSchema = z.strictObject({
  kind: z.literal('package_hooks'),
  ...byTheComputer,
  /** Never set: it belongs to no chat. */
  chatId: z.undefined().optional(),
  packageName: ShortTextSchema,
  /** The folder's own name on that computer; never the path to it. */
  folder: RecordPathSchema,
  /** How many commands it declares; never the commands, which can carry a token. */
  count: z.number().int().min(0).max(COUNT_MAX),
  /** Allowed; held back; or held back and naming no file DorkOS can check. */
  outcome: z.enum(['allowed', 'held_back', 'held_back_unpinnable']),
});

/** The latest time a date can hold, so a line can always be written from it. */
const TIME_MAX = 8_640_000_000_000_000;

/** Records another computer made and could not save, given up while its disk took none. */
export const RecordsLostRecordSchema = z.strictObject({
  kind: z.literal('records_lost'),
  ...byTheComputer,
  /** Never set: they can come from several chats. */
  chatId: z.undefined().optional(),
  count: z.number().int().min(1).max(COUNT_MAX),
  /** When the first and the last of them were made, on the computer's clock. */
  firstAt: ComputerTimeSchema.max(TIME_MAX),
  lastAt: ComputerTimeSchema.max(TIME_MAX),
});
