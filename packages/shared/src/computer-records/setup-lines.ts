/**
 * What a computer reports about its own disk, with no run: an agent's own
 * folder changed, a launch at Full loaded settings nobody approved, the Full
 * preset let an installed package's commands run or held them back, a Codex
 * home holds a Claude account, or records it could not save were lost. Each names its facts from closed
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
  RecordIdSchema,
  RecordPathSchema,
  ShortTextSchema,
} from './base.js';
import { ComputerMarkGateSchema } from './marks.js';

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

/**
 * The line that counts a package's changes that got no line of their own. It
 * says what happened in the hour, not what is allowed now: that may have changed.
 *
 * @param line - Who and where, as the line names them; the most commands any
 *   of those versions declared; how many changes; and whether they were held back.
 */
export function changedAgainLine(line: {
  named: string;
  place: string;
  count: number;
  moreChanges: number;
  heldBack: boolean;
}): string {
  const { named, place, count, moreChanges, heldBack } = line;
  const times = moreChanges === 1 ? '1 more time' : `${moreChanges} more times`;
  const commands = `up to ${count} command${count === 1 ? '' : 's'}`;
  return (
    `${named[0]!.toUpperCase()}${named.slice(1)} changed ${times} in the last hour ${place}. ` +
    (heldBack
      ? `DorkOS held back ${commands} each time: it did not install the package`
      : `DorkOS let it run ${commands} automatically each time, without asking`)
  );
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

/**
 * What a launch at Full loads that a launch below Full holds, each in a person's words. The
 * computer names the parts and its home writes the words, so both read them here.
 */
const FULL_LOAD_PARTS = {
  'folder-hooks': 'its hooks and settings',
  'folder-mcp': 'its MCP servers file',
  'folder-manifest': 'its agent file',
  'repo-local': 'its settings.local.json',
  'repo-hooks': "the repo's hooks and settings",
  'repo-mcp': 'its MCP servers',
  'repo-allow': 'new allow rules',
} as const;

/** One part a launch at Full loaded. */
export type FullLoadPart = keyof typeof FULL_LOAD_PARTS;

/** The limit a launch below Full meets for any of the parts. */
export const FULL_LOAD_LIMIT = 'they wait for a person';

/**
 * What a launch at Full did, as its line says it.
 *
 * @param parts - What it loaded.
 * @param place - The repository folder it was loaded in; none for an agent's own folder.
 */
export function fullLoadDid(parts: readonly FullLoadPart[], place?: string): string {
  const named = parts.map((part) => FULL_LOAD_PARTS[part]).join(', ');
  return place === undefined
    ? `loaded ${named}, which nobody approved`
    : `loaded ${named} nobody approved in ${place}`;
}

/** What a launch at Full loaded on another computer that a launch below Full holds. */
export const FullLoadRecordSchema = z.strictObject({
  kind: z.literal('full_load'),
  ...byTheComputer,
  /** Never set: a line about a launch at Full names no chat, on any computer. */
  chatId: z.undefined().optional(),
  /** Whose launch the computer says it was: named only when its home placed that agent there. */
  agentId: RelayAgentIdSchema.optional(),
  actionId: z.enum(['folder-config.load', 'repo-config.load']),
  parts: z
    .array(z.enum(Object.keys(FULL_LOAD_PARTS) as [FullLoadPart, ...FullLoadPart[]]))
    .min(1)
    .max(Object.keys(FULL_LOAD_PARTS).length),
  /** The repository folder's own name on that computer; never the path to it. */
  folder: RecordPathSchema.optional(),
});

/** A Codex home on another computer holds a Claude account's folder: its home owns the sentence. */
export const CodexFolderNestedRecordSchema = z.strictObject({
  kind: z.literal('codex_folder_nested'),
  ...byTheComputer,
  /** Never set: it belongs to no chat. */
  chatId: z.undefined().optional(),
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
  /** How many changes in the last hour got no line of their own, on the line that counts them. */
  moreChanges: z.number().int().min(1).max(COUNT_MAX).optional(),
});

/**
 * A tool call a gate on another computer refused because of a mark, in a chat with no run it knows:
 * `mark_refused` with no run. Its home names the chat only when it is bound to that computer.
 */
export const RunlessRefusalRecordSchema = z.strictObject({
  kind: z.literal('runless_refusal'),
  ...byTheComputer,
  chatId: RecordChatIdSchema,
  gate: ComputerMarkGateSchema,
  /** The tool by its id, or a digest when its name is not one. */
  toolRef: RecordIdSchema.max(160),
  /** How many more times it was refused in the last hour, on the line that counts them. */
  moreTimes: z.number().int().min(1).max(COUNT_MAX).optional(),
});

/**
 * A chat on another computer goes by a new id, and no run it knows says so: `chat_renamed` with no
 * run. Its home ties the new id to that computer with every limit its own record of the old one
 * has, and answers it as taken only then.
 */
export const RunlessRenameRecordSchema = z.strictObject({
  kind: z.literal('runless_rename'),
  ...byTheComputer,
  /** Never set: the two ids say which chat. */
  chatId: z.undefined().optional(),
  fromChatId: RecordIdSchema,
  toChatId: RecordIdSchema,
  /**
   * The computer raised an outside mark on the old chat that its home may not have yet: this
   * record can arrive before it.
   */
  outside: z.literal(true).optional(),
});

/**
 * The record of a rename in a chat with no run.
 *
 * @param rename - The two ids, and whether a mark raised on the old one may not be home yet.
 * @param at - When, on the computer's clock.
 */
export function renameRecord(
  { from, to, outside }: { from: string; to: string; outside: boolean },
  at: number
): z.infer<typeof RunlessRenameRecordSchema> {
  return {
    kind: 'runless_rename',
    actor: { kind: 'runtime', runtime: 'dorkos' },
    at,
    fromChatId: from,
    toChatId: to,
    ...(outside ? { outside: true as const } : {}),
  };
}

/** What ended a held plugin reload's wait. */
const RELOAD_RELEASES = ['cache-cold', 'ceiling', 'hand-triggered'] as const;

/** What a plugin reload's line is written from. */
export interface PluginReloadFacts {
  /** Whether it waited first. */
  readonly deferred: boolean;
  /** How long it waited, in ms. */
  readonly heldMs: number;
  /** What ended the wait; none when it never waited. */
  readonly release?: (typeof RELOAD_RELEASES)[number];
}

/**
 * What Activity says a plugin reload did, in words that need no knowledge of caches.
 *
 * @param reload - What happened.
 * @param computer - What to call the linked computer it happened on; none for this one.
 */
export function pluginReloadLine(reload: PluginReloadFacts, computer?: string): string {
  const did = `Switched on new plugins in a chat${computer === undefined ? '' : ` on ${computer}`}`;
  const minutes = Math.max(1, Math.round(reload.heldMs / 60_000));
  if (reload.release === 'hand-triggered') return `${did} because you asked for them now`;
  if (!reload.deferred) return did;
  return reload.release === 'cache-cold'
    ? `${did} once it was free, ${minutes} min later`
    : `${did} after waiting ${minutes} min for a quiet moment`;
}

/** The most tokens, and the longest wait in ms, a reload's line carries. */
const RELOAD_NUMBER_MAX = 1_000_000_000;

/**
 * A plugin reload that cost a chat its cached conversation, on another computer. A held one is
 * applied from a timer, so it names no run; its servers are counted, never named.
 */
export const PluginReloadedRecordSchema = z.strictObject({
  kind: z.literal('plugin_reloaded'),
  ...byTheComputer,
  /** The chat that paid for it: named only when it is bound to that computer. */
  chatId: RecordChatIdSchema,
  deferred: z.boolean(),
  heldMs: z.number().int().min(0).max(RELOAD_NUMBER_MAX),
  release: z.enum(RELOAD_RELEASES).optional(),
  contextTokens: z.number().int().min(0).max(RELOAD_NUMBER_MAX).optional(),
  mcpServersAdded: z.number().int().min(0).max(COUNT_MAX),
  mcpServersRemoved: z.number().int().min(0).max(COUNT_MAX),
  lspToolChange: z.enum(['adds', 'may-add', 'removes', 'may-remove']).nullable(),
});

/** The latest time a date can hold, so a line can always be written from it. */
const TIME_MAX = 8_640_000_000_000_000;

/** Records another computer made and lost: its disk took none, or they could never be sent. */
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
