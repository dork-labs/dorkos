import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Every caller reads the work order (DOR-5064, ADR 261122-161025): nobody picks
 * the next ticket by hand. A paragraph in a caller that talks about choosing
 * what comes next must name `flow next` or `flow order` in the same paragraph,
 * and the retired picking rules (the fix-queue file, "highest-ranked Must",
 * "rank order") may appear only beside one of those commands.
 */
const REPO_ROOT = join(import.meta.dirname, '..', '..');

/** Words that mean "choose the next ticket". */
const PICKING = /what['’]s next|next unstarted|fix-queue|highest-ranked (\w+ )?must|rank order/i;
/** The one source of the answer. */
const WORK_ORDER = /flow (next|order)\b/;

/** Tracked files that tell an agent what to work on next. */
function trackedCallers(): string[] {
  const out = execFileSync(
    'git',
    [
      'ls-files',
      '--',
      'AGENTS.md',
      'contributing/prioritization.md',
      '.dork/HEARTBEAT.md',
      '.claude/skills/*/SKILL.md',
      '.agents/skills/*/SKILL.md',
    ],
    { cwd: REPO_ROOT, encoding: 'utf8' }
  );
  return out.split('\n').filter(Boolean);
}

/**
 * The coordinator's lead and worker briefs live in the untracked `.temp/coord/briefs`,
 * so only a local run sees them; CI checks the tracked callers alone.
 */
function localBriefs(): string[] {
  const dir = '.temp/coord/briefs';
  if (!existsSync(join(REPO_ROOT, dir))) return [];
  return readdirSync(join(REPO_ROOT, dir))
    .filter((name) => name.startsWith('_') && name.endsWith('.md'))
    .map((name) => `${dir}/${name}`);
}

/**
 * Paragraphs that pick work without naming the work order. A paragraph ends at a
 * blank line or where a top-level list item starts, so one checklist line is one
 * paragraph.
 */
function handPicks(file: string, text: string): string[] {
  return text
    .split(/\n\s*\n|\n(?=(?:[-*]|\d+\.) )/)
    .filter((para) => PICKING.test(para) && !WORK_ORDER.test(para))
    .map((para) => `${file}: ${para.trim().split('\n')[0]}`);
}

describe('work-order callers', () => {
  it('every caller that picks what is next reads flow next or flow order', () => {
    const files = [...trackedCallers(), ...localBriefs()];
    expect(files).toContain('contributing/prioritization.md');
    const violations = files.flatMap((file) =>
      handPicks(file, readFileSync(join(REPO_ROOT, file), 'utf8'))
    );
    expect(violations).toEqual([]);
  });

  it('flags a hand pick and accepts one that names the work order', () => {
    expect(handPicks('x.md', 'Take the highest-ranked Must.\n\nOther.')).toEqual([
      'x.md: Take the highest-ranked Must.',
    ]);
    expect(handPicks('x.md', "Decide what's next\nfrom the board.")).toHaveLength(1);
    expect(handPicks('x.md', 'Read FIX-QUEUE.md first.')).toHaveLength(1);
    expect(handPicks('x.md', "For what's next, run `flow next --json`.")).toEqual([]);
    expect(handPicks('x.md', 'The next unstarted item comes from\n`flow order -n 5`.')).toEqual([]);
    // The command must sit in the same paragraph, not the next one.
    expect(handPicks('x.md', "What's next?\n\nRun `flow next`.")).toHaveLength(1);
  });
});
