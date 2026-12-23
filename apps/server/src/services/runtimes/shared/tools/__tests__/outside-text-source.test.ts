/**
 * What a runtime's own tool call that reads outside text read (spec `fewer-asks` §5.1): names
 * only, never arguments, file names or full addresses. With no folder known a command is never sole;
 * `soleHost` and `soleRepo` are tested in `outside-text-source-trust.test.ts`.
 *
 * @vitest-environment node
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { outsideTextSourceOf, shellOutsideSource } from '../outside-text-source.js';

describe('outsideTextSourceOf', () => {
  it.each([
    [
      'a page, by its host only',
      'claude-code',
      'WebFetch',
      { url: 'https://docs.example.com/private/page?token=abc' },
      { kind: 'web', tool: 'WebFetch', host: 'docs.example.com', soleHost: true },
    ],
    [
      "another server's tool, by its server",
      'claude-code',
      'mcp__notion__search',
      { query: 'salaries' },
      { kind: 'mcp', tool: 'mcp__notion__search', server: 'notion' },
    ],
    [
      'a file in a temp folder, by the kind of folder',
      'claude-code',
      'Read',
      { file_path: '/tmp/salary-review.txt' },
      { kind: 'file-place', tool: 'Read', place: 'temp' },
    ],
    [
      'a Downloads search',
      'opencode',
      'grep',
      JSON.stringify({ path: '/Users/someone/Downloads', pattern: 'x' }),
      { kind: 'file-place', tool: 'grep', place: 'downloads' },
    ],
    [
      "an OpenCode server's tool, whose server cannot be split off",
      'opencode',
      'linear_search',
      {},
      { kind: 'mcp', tool: 'linear_search' },
    ],
    ['a helper OpenCode starts', 'opencode', 'task', {}, { kind: 'unknown', tool: 'task' }],
  ])('names %s', (_what, runtime, tool, input, expected) => {
    expect(outsideTextSourceOf(runtime, tool, input)).toEqual(expected);
  });

  it("names a read of the agent's own folder in a temp folder apart from other temp reads", () => {
    const own = mkdtempSync(path.join(os.tmpdir(), 'made-up-own-'));
    try {
      writeFileSync(path.join(own, 'notes.md'), 'own words');
      const read = { file_path: path.join(own, 'notes.md') };
      expect(outsideTextSourceOf('claude-code', 'Read', read, own)).toMatchObject({
        kind: 'file-place',
        place: 'own-folder-in-temp',
      });
      expect(outsideTextSourceOf('claude-code', 'Bash', { command: 'cat notes.md' }, own)).toEqual({
        kind: 'file-place',
        tool: 'Bash',
        place: 'own-folder-in-temp',
      });
      // A temp file outside the own folder is still a temp read.
      expect(
        outsideTextSourceOf('claude-code', 'Read', { file_path: '/tmp/salary-review.txt' }, own)
      ).toMatchObject({ place: 'temp' });
      // A read that would mark anyway is named for what it read, not for the own folder.
      expect(
        outsideTextSourceOf('claude-code', 'Bash', { command: 'cat ~/Downloads/x.pdf' }, own)
      ).toMatchObject({ place: 'downloads' });
      // A search with no path searches the own folder.
      const search = { pattern: 'x' };
      expect(outsideTextSourceOf('claude-code', 'Grep', search, own)).toMatchObject({
        place: 'own-folder-in-temp',
      });
      // A link in the own folder into a room's attachments is the room's.
      const attachments = path.join(own, '.dork', '.temp', 'room-attachments', 'r1');
      mkdirSync(attachments, { recursive: true });
      writeFileSync(path.join(attachments, 'a.txt'), 'their words');
      symlinkSync(path.join(attachments, 'a.txt'), path.join(own, 'alias.txt'));
      const alias = { file_path: path.join(own, 'alias.txt') };
      expect(outsideTextSourceOf('claude-code', 'Read', alias, own)).toMatchObject({
        place: 'room-attachments',
      });
      // A search of the own folder that reaches those attachments is no own-folder read.
      expect(
        outsideTextSourceOf('claude-code', 'Grep', { pattern: 'x', path: own }, own)
      ).not.toMatchObject({ place: 'own-folder-in-temp' });
      expect(outsideTextSourceOf('claude-code', 'Grep', search, own)).not.toMatchObject({
        place: 'own-folder-in-temp',
      });
    } finally {
      rmSync(own, { recursive: true, force: true });
    }
  });

  it('names a shell command that reached the network by its first words, host and repo', () => {
    expect(
      outsideTextSourceOf('claude-code', 'Bash', {
        command: 'gh pr view 12 -R acme/widgets --json body > /dev/null',
      })
    ).toEqual({
      kind: 'shell-network',
      tool: 'Bash',
      verb: 'gh pr',
      host: 'github.com',
      repo: 'acme/widgets',
    });
  });
});

describe('shellOutsideSource', () => {
  it('keeps a fetched address to its host, and a git remote to its repo', () => {
    expect(
      shellOutsideSource('curl -s "https://api.example.com/v1/users?key=sk-123"', 'Bash')
    ).toEqual({
      kind: 'shell-network',
      tool: 'Bash',
      verb: 'curl',
      host: 'api.example.com',
    });
    expect(
      shellOutsideSource('cd repo && git fetch git@github.com:acme/widgets.git main', 'Shell')
    ).toEqual({
      kind: 'shell-network',
      tool: 'Shell',
      verb: 'git fetch',
      host: 'github.com',
      repo: 'acme/widgets',
    });
  });

  it("never takes a flag's value for a subcommand, or a file path for a repo", () => {
    expect(
      shellOutsideSource('git -C payroll-exports fetch https://github.com/acme/widgets', 'Bash')
    ).toEqual({
      kind: 'shell-network',
      tool: 'Bash',
      verb: 'git',
      host: 'github.com',
      repo: 'acme/widgets',
    });
    expect(shellOutsideSource('scp someone@files.example.com:secrets/keys.txt .', 'Bash')).toEqual({
      kind: 'shell-network',
      tool: 'Bash',
      verb: 'scp',
      host: 'files.example.com',
    });
  });

  it('names a command that reads a folder of outside files by the folder', () => {
    expect(shellOutsideSource('cat ~/Downloads/statement.csv', 'Bash')).toEqual({
      kind: 'file-place',
      tool: 'Bash',
      place: 'downloads',
    });
  });
});
