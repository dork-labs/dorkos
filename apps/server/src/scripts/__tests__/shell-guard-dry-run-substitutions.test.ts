/**
 * What the count-only dry run says about a `$(…)` that made a write unclear: the program a
 * `NAME=$(…)` runs, and why a `date` or `mktemp` wasn't read. Every line here is made up.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { outputMiss, substitutionProgram } from '../shell-guard-dry-run-substitutions.js';

describe('the substitution counts', () => {
  it('names the program a substitution runs, from a fixed list', () => {
    expect(substitutionProgram('ROOT=$(git rev-parse --show-toplevel); echo x > $ROOT/a')).toBe(
      'git'
    );
    expect(substitutionProgram('D="$(/usr/bin/dirname "$0")"')).toBe('dirname');
    expect(substitutionProgram('X=$(made-up-tool --flag)')).toBe('other');
  });

  it.each([
    ['echo x > a-$(date).log', 'date-no-format'],
    ['echo x > a-$(date -s 1200 +%s).log', 'date-sets-clock'],
    ['echo x > a-$(date --set=noon +%s).log', 'date-sets-clock'],
    ['echo x > a-$(date 01011200 +%s).log', 'date-sets-clock'],
    ['echo x > a-$(date -f times +%s).log', 'date-flag'],
    ['echo x > a-$(date +%x).log', 'date-format-code'],
    ['echo x > a-$(date +%-d).log', 'date-format-code'],
    ['echo x > a-$(date +%Ey).log', 'date-format-code'],
    ['echo x > a-$(date +day%d).log', 'date-format-text'],
    ['echo x > "$(mktemp -t a -p d)"', 'mktemp-platform-form'],
    ['echo x > "$(mktemp --suffix=.txt)"', 'mktemp-flag'],
    ['echo x > "$(mktemp ~/a.XXXX)"', 'mktemp-template'],
    ['date() { :; }; echo x > a-$(date +%s).log', 'own-program'],
    ['PATH=/x; echo x > a-$(date +%s).log', 'path-set'],
    ['TZ=UTC; echo x > a-$(date +%s).log', 'clock-set'],
    ['PATH=/x; echo x > $(mktemp)', 'path-set'],
    ['echo x > a-`date +%s`.log', 'other-form'],
    ['echo x > a-$( date +%s).log', 'other-form'],
    ['echo x > a-$(/usr/bin/date +%s).log', 'other-form'],
    ['echo x > "$(/bin/mktemp)"', 'other-form'],
    ['echo x > a-$(date --utc +%s).log', 'date-flag'],
    ['echo x > a-$(date -u +%s)-$(mktemp -p d)-$(whoami).log', 'read'],
  ])('says why %j wasn’t read: %s', (command, why) => {
    expect(outputMiss(command)).toBe(why);
  });

  it('says nothing for a command that runs neither', () => {
    expect(outputMiss('echo x > $(whoami).log')).toBeUndefined();
    expect(outputMiss('echo updated > notes.txt')).toBeUndefined();
  });
});
