/**
 * Census (spec `fewer-asks` §5.5): every reader that marks a turn names what it read, so the mark
 * record can say why. Each call that marks a turn in the server's own code either passes a source
 * written out with its kind and the tool that read, or forwards a source a classifier named. A new
 * reader that names nothing, or names the retired `tool` kind, fails here.
 *
 * @vitest-environment node
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(import.meta.dirname, '../../../../..');

/** The calls that mark a turn as one that read outside text. */
const MARKING_CALL =
  /\b(markCallerTurnOutsider|markRunningTurnOutsider|noteReadMark|markChatTurnOutsideText|markCallerTurnWithSources|markCallerTurnReadingChats|markRuntimeRead|reportOutsideRead|(?<=spaceTurns\(\)\.)markOutsideText)\(/g;

/**
 * A DorkOS read that passes on the sources of what it returned (spec `fewer-asks` §8.2.1) names
 * them from what the server keeps, and names itself last, as a written-out tool name.
 */
const PASSES_ON_SOURCES = ['markCallerTurnWithSources', 'markCallerTurnReadingChats'];

/** Kinds a reader may name; `unknown` only where {@link UNKNOWN_ALLOWED} says why. */
const READ_KINDS = [
  'connector',
  'shell-network',
  'web',
  'mcp',
  'file-place',
  'room',
  'chat',
  'memory',
  'dorkos-tool',
];

/** Files that forward a source a caller or a classifier already named, by this argument name. */
const FORWARDERS: Record<string, string> = {
  'services/core/capabilities/mark-caller-turn.ts': 'source',
  'services/core/turn-power/turn-levels.ts': 'source',
  'services/runtimes/claude-code/tool-gate/outside-text-hook.ts': 'source',
  'services/runtimes/codex/tool-turn/outside-text-reads.ts': 'source',
  'services/runs/records/chat.ts': 'source',
  'services/runtimes/shared/tools/outside-text-stream.ts': 'source',
  'startup/records/agent-file-wiring.ts': 'source',
  'startup/records/record-ports.ts': 'source',
  'startup/runtimes/space-turn-wiring.ts': 'source',
};

/** Readers that cannot name a source, and why. */
const UNKNOWN_ALLOWED: Record<string, string> = {
  'services/core/turn-power/turn-levels.ts':
    'a renamed chat with no recorded level: its mark follows it, and no read of the new id names one',
  'services/runtimes/claude-code/tool-gate/outside-text-hook.ts':
    'a room file that could not be checked again once its call ended',
  'startup/wire-tools/wire-tools-server.ts': 'another computer reports a mark with no source',
  'startup/records/record-ports.ts': "a computer's stream record names no source",
};

/** Every non-test TypeScript file under the server's source. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [full] : [];
  });
}

/** The text of a call's arguments, up to its closing parenthesis. */
function argumentsAt(text: string, open: number): string {
  let depth = 1;
  let at = open;
  while (depth > 0 && at < text.length) {
    const char = text[at++];
    if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
  }
  return text.slice(open, at - 1);
}

/** Why one call fails the census, or `null` when it names its source. */
function problemWith(file: string, args: string, call: string): string | null {
  if (PASSES_ON_SOURCES.includes(call)) {
    return /,\s*'[\w.-]+'\s*,?\s*$/.test(args) ? null : 'names no tool';
  }
  const literal = /kind: '([\w-]+)'/.exec(args)?.[1];
  if (literal === 'unknown') return UNKNOWN_ALLOWED[file] ? null : 'names its source unknown';
  if (literal !== undefined) {
    if (!READ_KINDS.includes(literal)) return `names the kind '${literal}'`;
    // The `tool` key, or its shorthand, inside the source written out: never a word in a comment.
    return /[{,]\s*tool\s*[:,}]/.test(args) ? null : 'names no tool';
  }
  // A classifier names it (`runtimes/shared/tools/outside-text-source.ts`).
  if (/\b(?:outsideTextSourceOf|shellOutsideSource)\(/.test(args)) return null;
  const forwarded = FORWARDERS[file];
  return forwarded && new RegExp(`\\b${forwarded}\\b`).test(args) ? null : 'names no source';
}

describe('mark source census', () => {
  it('every reader that marks a turn names what it read', () => {
    const problems: string[] = [];
    let calls = 0;
    for (const full of sourceFiles(SRC)) {
      const file = path.relative(SRC, full).split(path.sep).join('/');
      const text = readFileSync(full, 'utf8');
      for (const match of text.matchAll(MARKING_CALL)) {
        const before = text.slice(Math.max(0, match.index - 16), match.index);
        // A definition, not a call.
        if (/function\s+$/.test(before)) continue;
        calls += 1;
        const args = argumentsAt(text, match.index + match[0].length);
        const problem = problemWith(file, args, match[1]!);
        if (problem) problems.push(`${file}: ${match[1]} ${problem}`);
      }
    }
    expect(problems).toEqual([]);
    // The scan found the readers at all: a moved folder must not pass this by finding none.
    expect(calls).toBeGreaterThan(20);
  });
});
