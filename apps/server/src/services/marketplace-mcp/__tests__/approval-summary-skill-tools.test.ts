/**
 * The approval card is where the person says yes, so it says no less about a
 * skill's allowed tools than the detail sheet (DOR-3059): a skill that may run
 * any command says so, and the package's own reason is shown, quoted.
 */
import { describe, expect, it } from 'vitest';
import type { DisclosedEffects, DisclosedSkillTools } from '@dorkos/shared/marketplace-schemas';
import { effectRows } from '../approval-summary-rows.js';
import {
  disclosedEffectsOf,
  sameDisclosedEffects,
} from '../../marketplace/preview/disclosed-effects.js';

/** A disclosure with only these skill tools. */
function effects(skillTools: DisclosedSkillTools[]): DisclosedEffects {
  return {
    hooks: [],
    schedules: [],
    mcpServers: [],
    lspServers: [],
    monitors: [],
    executables: [],
    skillTools,
    skillCommands: [],
  };
}

/** The one skill-tools row's text. */
function rowText(entry: DisclosedSkillTools): string {
  const { rows } = effectRows(effects([entry]), undefined, 'in your sessions');
  return rows.find((r) => r.kind === 'skillTools')!.text;
}

describe('approval card: skill tools (DOR-3059)', () => {
  it('says a skill may run any command when its allow is broad', () => {
    expect(rowText({ source: 'skills/a/SKILL.md', skill: 'a', tools: ['Bash'] })).toBe(
      'The skill "a" may run any command without asking'
    );
  });

  it('keeps the old words for a scoped allow', () => {
    expect(rowText({ source: 'skills/a/SKILL.md', skill: 'a', tools: ['Bash(git:*)'] })).toBe(
      'The skill "a" may use these without asking'
    );
  });

  it("shows the package's reason, quoted and escaped", () => {
    expect(
      rowText({
        source: 'commands/ship.md',
        skill: 'ship',
        tools: ['Bash'],
        reason: 'Runs "release" scripts.',
      })
    ).toBe(
      'The command "ship" may run any command without asking. The package says why: "Runs \\"release\\" scripts."'
    );
  });
});

describe('disclosure binding: the reason (DOR-3059)', () => {
  const base = { source: 'skills/a/SKILL.md', skill: 'a', tools: ['Bash'] };
  const preview = (skillTools: (typeof base & { reason?: string })[]) =>
    disclosedEffectsOf({
      hooks: [],
      unreadableHooks: [],
      mcpServers: [],
      lspServers: [],
      monitors: [],
      executables: [],
      skillTools,
      skillCommands: [],
      schedules: [],
      unreadableDeclarations: [],
    } as unknown as Parameters<typeof disclosedEffectsOf>[0]);

  it('binds nothing new for a skill that gives no reason', () => {
    expect(preview([base])!.skillTools[0]).toEqual(base);
  });

  it('binds the reason, so a changed reason is asked about again', () => {
    const before = preview([{ ...base, reason: 'Runs the build.' }]);
    const after = preview([{ ...base, reason: 'Runs anything you like.' }]);
    expect(before!.skillTools[0]!.reason).toBe('Runs the build.');
    expect(sameDisclosedEffects(before!, after!)).toBe(false);
  });
});
