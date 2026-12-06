import { describe, expect, it } from 'vitest';
import {
  allowsCommands,
  broadCommandAllows,
  isBroadCommandAllow,
  parseAllowedTools,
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

  it('reads anything else as none', () => {
    expect(parseAllowedTools(undefined)).toEqual([]);
    expect(parseAllowedTools({ Bash: true })).toEqual([]);
  });
});
