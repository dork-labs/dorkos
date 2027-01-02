/**
 * What each "Always allow" rule covers, in plain words.
 *
 * A card shows the words with the exact rule under them. The words may sound
 * wider than the rule, never narrower: a rule this module isn't sure about gets
 * no words, and the card shows the rule alone.
 *
 * @module features/ask/lib/always-allow-lines
 */
import type { AlwaysAllowScope } from '@dorkos/shared/types';
import { splitRequestText } from '@dorkos/shared/approval-request';
import { parseMcpToolName, quotedMcpServerLabel, sharesMcpServerLabel } from '@/layers/shared/lib';

/** A run of words, or a command to draw as code. */
export type AlwaysAllowWords = string | { code: string };

/** One rule as the card lists it. */
export interface AlwaysAllowLine {
  /** The rule exactly as it came. */
  rule: string;
  /** What it covers in plain words, or `undefined` to show the rule alone. */
  words?: AlwaysAllowWords[];
  /** `any` is every command, `wide` is listed above `narrow`. */
  reach: 'any' | 'wide' | 'narrow';
}

/** Programs that run whatever script or code they are handed. */
const SCRIPT_RUNNERS: ReadonlySet<string> = new Set(
  'bash sh zsh dash ksh fish node deno bun python python3 perl ruby php'.split(' ')
);

/** Programs that run the command that follows them. */
const COMMAND_RUNNERS: ReadonlySet<string> = new Set(
  'sudo doas env nice nohup time timeout command exec'.split(' ')
);

/** An option, a number or time, or `NAME=value`: words that name no command. */
const NAMES_NO_COMMAND = /^(?:[-+].*|[\d.]+[smhd]?|[A-Za-z_]\w*=.*)$/;

/** A word without its quotes and backslashes. */
function plainWord(word: string): string {
  return word.replace(/["'\\]/g, '');
}

/** The program a word names, however it is spelled. */
function programName(word: string): string {
  return plainWord(word).replace(/^.*\//, '').toLowerCase();
}

/** Whether a word names a script runner or `xargs`, however it is spelled. */
function runsWhatItIsGiven(word: string): boolean {
  const name = programName(word).replace(/[\d.]+$/, '');
  return name === 'xargs' || name === 'nodejs' || SCRIPT_RUNNERS.has(name);
}

/**
 * Whether a command could run code its own text doesn't show. A script runner
 * is clear only when it comes first, by its plain name, with a script after it.
 */
function mayRunOtherCode(program: string, rest: readonly string[], first: string): boolean {
  if ([first, ...rest].some((word) => word.startsWith('#'))) return true;
  if (rest.some(runsWhatItIsGiven)) return true;
  if (!runsWhatItIsGiven(first)) return false;
  const plain = rest.map(plainWord);
  return (
    !SCRIPT_RUNNERS.has(program) ||
    /^[-+]/.test(plain[0]!) ||
    plain.some((word) => word === '-' || /^\/(?:dev|proc)\//.test(word))
  );
}

/** Built-in tools that act on files anywhere once the whole tool is allowed. */
const FILE_TOOLS: ReadonlySet<string> = new Set(['Read', 'Edit', 'Write']);

/** The other built-in tools whose bare name covers every use. */
const WHOLE_TOOLS: ReadonlySet<string> = new Set([
  'NotebookEdit',
  'WebSearch',
  'WebFetch',
  'Skill',
  'Agent',
  'Task',
]);

/** Codex's own lines, which are plain words already. */
const CODEX_LINE = /^(?:this command|these permissions|more edits to these files|this site: \S+)$/;

/** A tool, with or without a limit. Modes, folders, removals and blocks never match. */
const ALLOW_RULE = /^(?:\*|[A-Za-z][\w*-]*)(?:\(.*\))?$/s;

/** One side of an app tool's name that can only be read one way. */
const MCP_PART = /^(?!_)[\w-]+(?<!_)$/;

/**
 * The words for a whole server's tools, in the choice and in the list.
 *
 * @param server - The server part of `mcp__<server>__<tool>`.
 */
export function everyToolFrom(server: string): string {
  return `Every tool from ${quotedMcpServerLabel(server)}, including ones it adds later`;
}

/** Whether text holds a line break, or anything a card would draw as a mark. */
function hidesSomething(text: string): boolean {
  return (
    /[\n\v\f\r\u0085\u2028\u2029]/.test(text) ||
    splitRequestText(text).some((segment) => 'mark' in segment)
  );
}

/** What a shell command rule covers, or `undefined` when its words could mislead. */
function commandLine(limit: string): Omit<AlwaysAllowLine, 'rule'> | undefined {
  if (limit === '*') return { words: ['Any command'], reach: 'any' };
  const open = limit.endsWith(' *') || limit.endsWith(':*');
  const command = open ? limit.slice(0, -2) : limit;
  if (command === '' || command !== command.trim() || command.includes('*')) return undefined;

  const [first = '', ...rest] = command.split(/\s+/);
  const program = first.slice(first.lastIndexOf('/') + 1);
  const takesAnyCode = SCRIPT_RUNNERS.has(program) && rest.every((word) => word.startsWith('-'));
  const code = { code: command };
  const startsWith = ['Any command that starts with ', code];

  if (takesAnyCode) {
    return {
      words: open
        ? [...startsWith, ', including any script or code']
        : ['Any script or code given to ', { code: first }],
      reach: 'wide',
    };
  }
  if (program === 'xargs') {
    return { words: open ? startsWith : [code, ', on anything passed to it'], reach: 'wide' };
  }
  if (mayRunOtherCode(program, rest, first)) return undefined;
  if (!open) return { words: ['This command: ', code], reach: 'narrow' };
  const anyCommandAfter =
    COMMAND_RUNNERS.has(programName(first)) &&
    rest.every((word) => NAMES_NO_COMMAND.test(plainWord(word)));
  return { words: startsWith, reach: anyCommandAfter ? 'wide' : 'narrow' };
}

/** What an app's rule covers, or `undefined` when its name splits more than one way. */
function appLine(rule: string): Omit<AlwaysAllowLine, 'rule'> | undefined {
  const parts = rule.slice('mcp__'.length).split('__');
  const server = parts[0]!;
  if (parts.length > 2 || !parts.every((part) => MCP_PART.test(part))) return undefined;
  if (sharesMcpServerLabel(server)) return undefined;
  const tool = parseMcpToolName(rule)?.toolLabel;
  return {
    words: [
      tool === undefined
        ? everyToolFrom(server)
        : `Just “${tool}”, from ${quotedMcpServerLabel(server)}`,
    ],
    reach: 'narrow',
  };
}

/** What one rule covers, or `undefined` to show it as it came. */
function plainLine(
  rule: string,
  scope: AlwaysAllowScope | undefined
): Omit<AlwaysAllowLine, 'rule'> | undefined {
  if (hidesSomething(rule)) return undefined;
  if (CODEX_LINE.test(rule)) return { reach: 'narrow' };
  if (rule === 'Bash') return { words: ['Any command'], reach: 'any' };
  if (rule.startsWith('Bash(') && rule.endsWith(')')) return commandLine(rule.slice(5, -1));
  if (rule.startsWith('mcp__')) return appLine(rule);
  if (FILE_TOOLS.has(rule)) {
    return { words: [`Every use of ${rule}, in any folder`], reach: 'narrow' };
  }
  if (WHOLE_TOOLS.has(rule)) return { words: [`Every use of ${rule}`], reach: 'narrow' };
  // The scope is the card's widest, so only "this chat" is true of every line on it.
  if (rule === 'mode: acceptEdits' && scope === 'session') {
    return {
      words: ['Change and delete files in its folders without asking, for this chat'],
      reach: 'wide',
    };
  }
  return undefined;
}

/**
 * The rules an "Always allow" adds, in the order a card lists them: every
 * command first, then the wide ones and any shown as they came, then the rest.
 *
 * @param adds - The rules as the server sent them.
 * @param scope - The widest reach on the card, when the server named it.
 */
export function alwaysAllowLines(
  adds: readonly string[],
  scope: AlwaysAllowScope | undefined
): AlwaysAllowLine[] {
  const lines = adds.map((rule): AlwaysAllowLine => ({
    rule,
    ...(plainLine(rule, scope) ?? { reach: 'wide' }),
  }));
  return (['any', 'wide', 'narrow'] as const).flatMap((reach) =>
    lines.filter((line) => line.reach === reach)
  );
}

/**
 * Whether every line lets something more through. A mode, a folder, a removal, a
 * replacement or a block makes the list a change, not a cover.
 *
 * @param adds - The rules as the server sent them.
 */
export function onlyAddsAllows(adds: readonly string[]): boolean {
  return adds.every((rule) => CODEX_LINE.test(rule) || ALLOW_RULE.test(rule));
}
