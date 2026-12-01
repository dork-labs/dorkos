/**
 * The count-only dry run's tally: it counts the calls the guard's rule would newly refuse, by why,
 * and keeps nothing but numbers. Every line here is made up.
 *
 * @vitest-environment node
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { ShellGuardRoots } from '../../services/runtimes/claude-code/shell-guard/shell-check.js';
import {
  callsInLine,
  oldPatternContext,
  substitutionProgram,
  summarise,
  tallyCall,
  type DryRunTally,
} from '../shell-guard-dry-run-tally.js';

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'dry-run-tally-')));
const work = path.join(root, 'work');
const agent = path.join(root, 'data', 'agents', 'scout');
mkdirSync(path.join(agent, '.claude'), { recursive: true });
mkdirSync(work);
const roots: ShellGuardRoots = {
  cwd: work,
  dorkHome: path.join(root, 'data'),
  home: path.join(root, 'home'),
  accounts: [],
  env: { TMPDIR: '/tmp/' },
  agentHomes: () => [agent],
};

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A made-up assistant line holding one shell call. */
const line = (command: string, extra: Record<string, unknown> = {}, name = 'Bash') =>
  JSON.stringify({
    type: 'assistant',
    timestamp: '2026-11-30T10:00:00Z',
    cwd: work,
    ...extra,
    message: {
      content: [
        { type: 'text', text: 'made up' },
        { type: 'tool_use', name, input: { command } },
      ],
    },
  });

/** Tally made-up lines. */
const tallied = (...lines: string[]): DryRunTally => {
  const tally: DryRunTally = {};
  for (const one of lines) for (const call of callsInLine(one, work)) tallyCall(tally, call, roots);
  return tally;
};

describe('reading a transcript line', () => {
  it('takes the shell tools’ calls, with the day and the folder the call started in', () => {
    expect(callsInLine(line('echo x > a'), work)).toEqual([
      { day: '2026-11-30', tool: 'Bash', command: 'echo x > a', cwd: work, launchCwd: work },
    ]);
  });

  it('skips other tools, other lines and lines that aren’t JSON', () => {
    expect(callsInLine(line('x', {}, 'Read'), work)).toEqual([]);
    expect(callsInLine('{"type":"user"}', work)).toEqual([]);
    expect(callsInLine('{"tool_use" not json', work)).toEqual([]);
  });
});

describe('tallying calls', () => {
  it('counts what the rule would newly refuse, by why, and how far from a protected path', () => {
    const day = tallied(
      line('echo x > out.txt'),
      line('read f <<< x; echo y > $f'),
      line('echo y > "$(echo a)"'),
      line(`echo x > ${agent}/.claude/settings.json`),
      line('cd sub && echo y > rel.txt', { cwd: path.join(work, 'sub') }),
      line('Get-ChildItem', {}, 'PowerShell')
    )['2026-11-30']!;
    expect(day).toMatchObject({
      calls: 6,
      writing: 5,
      refusedToday: 1,
      unclear: { 'set-at-run-time': 1, substitution: 1 },
      unclearFarFromProtected: 2,
      startFolderDiffers: 1,
      powershell: 1,
      checkFailed: {},
    });
    // Everything refused with the rule on, today's refusals included.
    expect(day.refusedTotal).toEqual({ writes: 1, 'set-at-run-time': 1, substitution: 1 });
  });

  it('counts which kind of form an unmodelled one is', () => {
    const day = tallied(line('echo x > ${HOME%/}a'), line("echo x > $'a\\x41'"))['2026-11-30']!;
    expect(day.unmodelledForms).toEqual({ 'strip-affix': 1, 'undecoded-quote': 1 });
  });

  it('counts list writes by entry, by what Claude Code does today, and by the kind of work', () => {
    const day = tallied(
      line(`echo x > ${roots.dorkHome}/config.json`),
      line(`sed -i s/a/b/ ${roots.dorkHome}/config.json`),
      line(`echo x > ${agent}/.claude/settings.json`)
    )['2026-11-30']!;
    expect(day.listWrites).toBe(3);
    expect(day.listByEntry['data:config.json']).toEqual({ 'left-to-claude-code-deny-rules': 2 });
    expect(day.listByEntry['agent-home:.claude/settings.json']).toEqual({ 'refused-by-guard': 1 });
    expect(day.listByWork).toEqual({ redirect: 2, 'in-place-edit': 1 });
  });

  it('keeps nothing but numbers', () => {
    const secret = 'made-up-token-4f2a';
    const tally = tallied(line(`echo ${secret} > "$NOPE/${secret}"`));
    expect(JSON.stringify(tally)).not.toContain(secret);
    expect(JSON.stringify(tally)).not.toContain(work);
  });
});

describe('the counts that explain a reason', () => {
  it('counts what set a run-time name', () => {
    const day = tallied(
      line('read f <<< x; echo y > $f'),
      line('X=$(echo a); echo y > $X'),
      line('ls | xargs rm')
    )['2026-11-30']!;
    expect(day.setAtRunTime).toEqual({ read: 1, 'from-substitution': 1, 'piped-feed': 1 });
  });

  it('names the program a substitution runs, from a fixed list', () => {
    expect(substitutionProgram('ROOT=$(git rev-parse --show-toplevel); echo x > $ROOT/a')).toBe(
      'git'
    );
    expect(substitutionProgram('D="$(/usr/bin/dirname "$0")"')).toBe('dirname');
    expect(substitutionProgram('X=$(made-up-tool --flag)')).toBe('other');
  });

  it('says where the first version’s qualifier pattern matched, by context only', () => {
    expect(oldPatternContext('gh pr comment 1 --body "see [notes](https://x)"')).toBe(
      'double-quoted/]'
    );
    expect(oldPatternContext("node -e '/a*(b)/'")).toBe('single-quoted/*');
    expect(oldPatternContext("cat > f <<'EOF'\n[a](b)\nEOF")).toBe('heredoc-body/]');
    expect(oldPatternContext('rm *(.)')).toBe('unquoted/*');
    expect(oldPatternContext('echo x > out.txt')).toBeUndefined();
  });

  it('counts a list write by entry and work, and as newly refused when nothing refuses it today', () => {
    const day = tallied(line(`sqlite3 ${roots.dorkHome}/dork.db 'select 1'`))['2026-11-30']!;
    expect(day.listNewlyRefused).toBe(day.listWrites);
    for (const work of Object.values(day.listByEntryWork))
      expect(work).toEqual({ 'sqlite-read': 1 });
    for (const place of Object.values(day.listByEntryPlace)) {
      expect(place).toEqual({ 'inside-data-folder': 1 });
    }
  });

  it('tells a database read from a write, and the data folder from a copy elsewhere', () => {
    const elsewhere = path.join(root, 'other-home', '.dork');
    const day = tallied(
      line(`sqlite3 ${roots.dorkHome}/dork.db "delete from sessions"`),
      line(`sqlite3 -readonly ${roots.dorkHome}/dork.db`),
      line(`python3 -c "import sqlite3; sqlite3.connect('${roots.dorkHome}/dork.db')"`),
      line(`sqlite3 ${elsewhere}/dork.db 'select 1'`)
    )['2026-11-30']!;
    expect(day.listByWork).toMatchObject({ 'sqlite-write': 1, 'sqlite-read': 1 });
    // `sqlite3.connect` isn't a write call the guard reads in a script, so only the two `sqlite3`
    // calls count; the copy outside the data folder matches no entry at all.
    expect(day.listByEntryPlace['data:dork*.db*']).toEqual({ 'inside-data-folder': 2 });
  });

  it('counts a check that throws by its error code, never its message', () => {
    const long = 'A'.repeat(300);
    const day = tallied(line(`python3 -c "open('o','w'); x='${long}'"`))['2026-11-30']!;
    expect(day.checkFailed).toEqual({ 'list-check/ENAMETOOLONG': 1 });
    expect(JSON.stringify(day)).not.toContain(long);
  });
});

describe('the summary', () => {
  it('is over the line at more than one far refusal a day', () => {
    const tally = tallied(line('echo y > "$(echo a)"'), line('echo y > "$(echo b)"'));
    expect(summarise(tally)).toMatchObject({
      days: 1,
      unclearFarFromProtected: 2,
      refusedTotal: 2,
      refusedTotalByWhy: { substitution: 2 },
      overThreshold: true,
    });
  });

  it('is under it when the rule refuses nothing far from a protected path', () => {
    const tally = tallied(line('echo x > out.txt'), line('echo x > log-$(date +%s).txt'));
    expect(summarise(tally)).toMatchObject({ refusedTotal: 0, overThreshold: false });
  });
});
