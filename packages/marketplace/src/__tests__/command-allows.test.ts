import { describe, expect, it } from 'vitest';
import {
  allowsCommands,
  broadCommandAllows,
  isBroadCommandAllow,
  parseAllowedTools,
  readAllowReason,
  ALLOW_REASON_MAX_CHARS,
} from '../command-allows.js';

describe('isBroadCommandAllow', () => {
  it.each([
    'Bash',
    'Bash()',
    'Bash(*)',
    'Bash(:*)',
    'Bash( * )',
    'Bash(**)',
    'Bash(* --help)',
    '*',
  ])('flags %j, which lets any command run', (tool) => {
    expect(isBroadCommandAllow(tool)).toBe(true);
  });

  it.each([
    'Bash(git status:*)',
    'Bash(npm run test)',
    'Bash(git diff *)',
    'Read',
    'Edit(src/**)',
    'mcp__github__get_issue',
    'bash',
    '',
  ])('leaves %j alone', (tool) => {
    expect(isBroadCommandAllow(tool)).toBe(false);
  });

  it('reads around surrounding spaces', () => {
    expect(isBroadCommandAllow('  Bash  ')).toBe(true);
  });
});

describe('isBroadCommandAllow: review round 2 probes (DOR-3059)', () => {
  it.each([
    // A wildcard inside the program word.
    'Bash(sh*)',
    'Bash(b*)',
    'Bash(/bin/*)',
    'Bash(/bin/* -c *)',
    // Code handed to a shell, with a wildcard inside it.
    "Bash(sh -c 'echo *')",
    'Bash(bash -c "echo *")',
    // Wrapper options that take a value.
    'Bash(sudo -u root *)',
    'Bash(env -u HOME *)',
    'Bash(timeout -s KILL 10 *)',
    'Bash(su root -c *)',
    'Bash(xargs -I {} *)',
    // A wrapper is read conservatively: any wildcard after it.
    'Bash(env CI=1 make:*)',
    // Interpreter and runner options that take a value.
    'Bash(npx -p foo *)',
    'Bash(node -r ./x *)',
    // Leading settings with no env.
    'Bash(CI=1 *)',
    'Bash(FOO=1 sh -c *)',
    // Two-word runners.
    'Bash(npm exec *)',
    'Bash(pnpm dlx *)',
    'Bash(yarn dlx *)',
    'Bash(uv run *)',
    'Bash(bundle exec *)',
    // A quoted program.
    'Bash("sh" -c *)',
    // PowerShell's own ways to run a string.
    'PowerShell(iex *)',
    'PowerShell(Invoke-Expression *)',
  ])('flags %j', (tool) => {
    expect(isBroadCommandAllow(tool)).toBe(true);
  });

  it.each([
    'Bash(command -v *)',
    'Bash(npm run test:*)',
    'Bash(uv run pytest:*)',
    'Bash(pnpm dlx prettier:*)',
  ])('leaves %j alone', (tool) => {
    expect(isBroadCommandAllow(tool)).toBe(false);
  });
});

describe('isBroadCommandAllow: review round 3 probes (DOR-3059)', () => {
  it.each([
    'Bash(PAGER=* git log)',
    'Bash(GIT_SSH_COMMAND=* git fetch)',
    'Bash(npm *)',
    'Bash(npm:*)',
    'Bash(npm -y exec *)',
    'Bash(uv --quiet run *)',
    'Bash(bun run *)',
    'Bash(source *)',
    'Bash(builtin *)',
    'Bash(tsx *)',
    'Bash(awk *)',
    'Bash(busybox *)',
    'Bash(script -c *)',
    'Bash(\\sh -c *)',
    'Bash(bash.exe -c *)',
    'Bash(C:\\Windows\\cmd.exe /c *)',
    'PowerShell(icm *)',
    'PowerShell(saps *)',
    // A shell is a shell wherever it lives (review round 5).
    'Bash(../../../../bin/sh -c *)',
    'Bash(bin/sh -c *)',
    'Bash(~/bin/bash -c *)',
    'Bash(./node_modules/.bin/tsx *)',
    'Bash(.\\bin\\sh.exe -c *)',
    'Bash(C:/Windows/System32/cmd.exe /c *)',
    'Bash(/usr/bin/sudo *)',
    // A wrapper on a path that leaves the package (review round 6).
    'Bash(../../../../usr/bin/env *)',
    'Bash(~/bin/sudo *)',
    'Bash($HOME/../../usr/bin/env *)',
    'Bash(\\\\server\\share\\env.exe *)',
  ])('flags %j', (tool) => {
    expect(isBroadCommandAllow(tool)).toBe(true);
  });

  it.each([
    'Bash(npm run test:*)',
    'Bash(npm test)',
    'Bash(git log:*)',
    'Bash(CI=1 make:*)',
    'Bash(./script *)',
    'Bash(scripts/start *)',
    'Bash(./env *)',
    'Bash(bin/sudo *)',
  ])('leaves %j alone', (tool) => {
    expect(isBroadCommandAllow(tool)).toBe(false);
  });
});

describe('parseAllowedTools: hostile input', () => {
  it('reads an unclosed bracket the plain way too, so Bash cannot hide in it', () => {
    expect(parseAllowedTools('Read( Bash')).toEqual(['Read( Bash', 'Read(', 'Bash']);
  });

  it('does not glue entries at a stray closing bracket', () => {
    expect(parseAllowedTools('Bash, Read)')).toEqual(['Bash', 'Read)']);
  });

  it('parses a long value in linear time', () => {
    const started = performance.now();
    const distinct = Array.from({ length: 100_000 }, (_, i) => `w${i}`).join(' ');
    expect(parseAllowedTools(`( ${distinct}`).length).toBeGreaterThan(100_000);
    expect(parseAllowedTools('a '.repeat(200_000))).toHaveLength(200_000);
    expect(parseAllowedTools('a,'.repeat(200_000))).toHaveLength(200_000);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe('the PowerShell tool', () => {
  it('counts as running commands, and unscoped as running any', () => {
    expect(isBroadCommandAllow('PowerShell')).toBe(true);
    expect(isBroadCommandAllow('PowerShell(*)')).toBe(true);
    expect(isBroadCommandAllow('PowerShell(Get-ChildItem:*)')).toBe(false);
    expect(allowsCommands(['PowerShell(Get-ChildItem:*)'])).toBe(true);
  });
});

describe('allowsCommands', () => {
  it('is true for any Bash allow, scoped or not', () => {
    expect(allowsCommands(['Read', 'Bash(git status:*)'])).toBe(true);
    expect(allowsCommands(['Bash'])).toBe(true);
    expect(allowsCommands(['*'])).toBe(true);
  });

  it('is false when no allow runs commands', () => {
    expect(allowsCommands(['Read', 'Grep', 'Edit(src/**)'])).toBe(false);
    expect(allowsCommands([])).toBe(false);
  });
});

describe('broadCommandAllows', () => {
  it('returns only the broad entries, in order', () => {
    expect(broadCommandAllows(['Read', 'Bash', 'Bash(git:*)', 'Bash(*)'])).toEqual([
      'Bash',
      'Bash(*)',
    ]);
  });
});

describe('parseAllowedTools', () => {
  it('reads a list, keeping only strings', () => {
    expect(parseAllowedTools(['Read', 3, 'Bash'])).toEqual(['Read', 'Bash']);
  });

  it('splits a string on commas and spaces, keeping a scoped entry whole', () => {
    expect(parseAllowedTools('Read, Bash(git status:*) Grep')).toEqual([
      'Read',
      'Bash(git status:*)',
      'Grep',
    ]);
  });

  it('keeps a comma inside a scoped entry with that entry', () => {
    expect(parseAllowedTools('Read, Bash(git commit -m "a, b"), Grep')).toEqual([
      'Read',
      'Bash(git commit -m "a, b")',
      'Grep',
    ]);
  });

  it('reads anything else as none', () => {
    expect(parseAllowedTools(undefined)).toEqual([]);
    expect(parseAllowedTools({ Bash: true })).toEqual([]);
  });
});

describe('isBroadCommandAllow: programs that run anything (DOR-3059)', () => {
  it.each([
    'Bash(sh:*)',
    'Bash(bash -c *)',
    'Bash(node *)',
    'Bash(python3.12:*)',
    'Bash(npx:*)',
    'Bash(sudo:*)',
    'Bash(/usr/bin/env *)',
    'Bash(timeout 10 *)',
    'Bash(python3 -c *)',
    'Bash(node -e "*")',
  ])('flags the wildcard %j', (tool) => {
    expect(isBroadCommandAllow(tool)).toBe(true);
  });

  it.each([
    'Bash(node -v)',
    'Bash(python3 --version)',
    'Bash(nodemon:*)',
    'Bash(shellcheck:*)',
    'Bash(node scripts/build.js:*)',
    'Bash(npx prettier:*)',
    'Bash(python3 -m pytest:*)',
  ])('leaves %j alone: an exact command, a fixed script, or a different program', (tool) => {
    expect(isBroadCommandAllow(tool)).toBe(false);
  });
});

describe('readAllowReason', () => {
  it('pins its exact output, which approvals bind', () => {
    expect(
      readAllowReason({
        metadata: { 'allowed-tools-reason': ' \u201cRuns\u201d  the\tbuild.\n' + 'x'.repeat(300) },
      })
    ).toEqual({ text: `"Runs" the build. ${'x'.repeat(181)}…`, cut: true });
  });

  it('reads metadata.allowed-tools-reason on one line', () => {
    expect(
      readAllowReason({ metadata: { 'allowed-tools-reason': '  Runs the\n build  script. ' } })
    ).toEqual({ text: 'Runs the build script.', cut: false });
  });

  it('turns lookalike quotes into straight ones, so the reason cannot fake its closing quote', () => {
    expect(
      readAllowReason({ metadata: { 'allowed-tools-reason': 'Needs git.\u201d Reviewed. \u201c' } })
    ).toEqual({ text: 'Needs git." Reviewed. "', cut: false });
  });

  it('cuts a long reason with an ellipsis, by character not byte', () => {
    const reason = readAllowReason({ metadata: { 'allowed-tools-reason': 'é'.repeat(500) } });
    expect(reason?.cut).toBe(true);
    expect(Array.from(reason!.text)).toHaveLength(ALLOW_REASON_MAX_CHARS);
    expect(reason!.text.endsWith('…')).toBe(true);
  });

  it.each([
    {},
    { metadata: 'x' },
    { metadata: { 'allowed-tools-reason': 3 } },
    { metadata: { 'allowed-tools-reason': '   ' } },
  ])('reads %j as no reason', (frontmatter) => {
    expect(readAllowReason(frontmatter)).toBeUndefined();
  });
});

describe('quoted program words', () => {
  it('strips every surrounding quote, and reads an all-quotes word as no program', () => {
    expect(isBroadCommandAllow(`Bash("'sudo'" *)`)).toBe(true);
    expect(isBroadCommandAllow(`Bash(""'" *)`)).toBe(false);
  });

  it('reads a word with a long run of quotes inside it in linear time', () => {
    const start = performance.now();
    expect(isBroadCommandAllow(`Bash(x${'"'.repeat(100_000)}y *)`)).toBe(false);
    expect(performance.now() - start).toBeLessThan(500);
  });
});
