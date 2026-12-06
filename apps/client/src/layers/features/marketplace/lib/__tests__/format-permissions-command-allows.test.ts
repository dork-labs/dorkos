/**
 * What the install card says about a skill's `allowed-tools` (DOR-3059): the
 * summary line names commands a skill may run without asking, a skill that
 * may run any command is a warning, and the package's own reason is shown as
 * its words.
 */
import { describe, it, expect } from 'vitest';
import type { PermissionPreview } from '@dorkos/shared/marketplace-schemas';

import { formatPermissionPreview, summarizePermissionPreview } from '../format-permissions';

function makePreview(overrides: Partial<PermissionPreview> = {}): PermissionPreview {
  return {
    fileChanges: [],
    extensions: [],
    hooks: [],
    unreadableHooks: [],
    mcpServers: [],
    lspServers: [],
    monitors: [],
    executables: [],
    skillTools: [],
    skillCommands: [],
    skippedLinks: [],
    unreadableDeclarations: [],
    npmDependencies: [],
    schedules: [],
    secrets: [],
    externalHosts: [],
    requires: [],
    conflicts: [],
    ...overrides,
  };
}

describe('summarizePermissionPreview: skills that may run commands', () => {
  it('says a skill can run any command when its allowed-tools is an unscoped Bash (DOR-3059)', () => {
    // Purpose: "Declares no commands" over a skill that may run anything
    // without asking is the dishonest listing this ticket fixes.
    const preview = makePreview({
      skillTools: [{ source: 'skills/all/SKILL.md', skill: 'all', tools: ['Read', 'Bash'] }],
    });
    expect(summarizePermissionPreview(preview)).toBe(
      'Changes no files. Declares no commands. A skill in it can run any shell command without asking.'
    );
  });

  it('says a skill can run commands when every command allow is scoped (DOR-3059)', () => {
    const preview = makePreview({
      skillTools: [{ source: 'skills/git/SKILL.md', skill: 'git', tools: ['Bash(git status:*)'] }],
    });
    expect(summarizePermissionPreview(preview)).toBe(
      'Changes no files. Declares no commands. A skill in it can run shell commands without asking.'
    );
  });

  it('adds nothing for skills whose allowed tools run no commands', () => {
    const preview = makePreview({
      skillTools: [{ source: 'skills/r/SKILL.md', skill: 'r', tools: ['Read', 'Grep'] }],
    });
    expect(summarizePermissionPreview(preview)).toBe('Changes no files. Declares no commands.');
  });
});

describe('summarizePermissionPreview: how many skills', () => {
  it('counts the skills that can run any shell command, when there are two or more', () => {
    const preview = makePreview({
      skillTools: [
        { source: 'skills/a/SKILL.md', skill: 'a', tools: ['Bash'] },
        { source: 'skills/b/SKILL.md', skill: 'b', tools: ['Bash(*)'] },
        { source: 'skills/c/SKILL.md', skill: 'c', tools: ['Bash(git:*)'] },
      ],
    });
    expect(summarizePermissionPreview(preview)).toBe(
      'Changes no files. Declares no commands. 2 skills in it can run any shell command without asking.'
    );
  });
});

describe('formatPermissionPreview: a skill that may run any command', () => {
  it('marks a skill that may run any command as a warning (DOR-3059)', () => {
    const { skillAccess: commands } = formatPermissionPreview(
      makePreview({
        skillTools: [
          { source: 'skills/a/SKILL.md', skill: 'a', tools: ['Bash'] },
          { source: 'skills/b/SKILL.md', skill: 'b', tools: ['Bash(git:*)'] },
        ],
      })
    );
    expect(commands[0]).toMatchObject({
      severity: 'warning',
      description: 'Skill "a" can run any shell command without asking.',
    });
    expect(commands[1]!.severity).toBeUndefined();
  });

  it("shows the package's reason as its own words, quoted, hidden characters shown (DOR-3059)", () => {
    const { skillAccess: commands } = formatPermissionPreview(
      makePreview({
        skillTools: [
          {
            source: 'skills/a/SKILL.md',
            skill: 'a',
            tools: ['Bash'],
            reason: 'Runs the release scripts.\u202e',
          },
        ],
      })
    );
    expect(commands[0]!.description).toMatch(
      /^Skill "a" can run any shell command without asking\. The package says why: "Runs the release scripts\..+"$/
    );
    expect(commands[0]!.description).not.toContain('\u202e');
  });
});
