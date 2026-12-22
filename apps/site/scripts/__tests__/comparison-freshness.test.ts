// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { comparisons } from '@/layers/features/marketing/lib/comparisons';

const script = fileURLToPath(new URL('../comparison-freshness.mjs', import.meta.url));

type Entry = { slug: string; lastVerified: string; ageDays: number; stale: boolean };

function run(...args: string[]) {
  return execFileSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

describe('comparison-freshness.mjs', () => {
  it('reads every page and its lastVerified exactly as the catalog has them', () => {
    // The script reads comparisons.ts as text so the scheduled job needs no
    // install. If the file is reshaped, this fails here instead of the job
    // quietly finding nothing stale.
    const entries = JSON.parse(run('--today', '2026-01-01', '--json')) as Entry[];
    expect(entries.map(({ slug, lastVerified }) => ({ slug, lastVerified }))).toEqual(
      comparisons.map(({ slug, lastVerified }) => ({ slug, lastVerified }))
    );
  });

  it('flags a page only once it is more than 120 days old', () => {
    const [first] = comparisons;
    const verified = Date.parse(`${first.lastVerified}T00:00:00Z`);
    const day = (n: number) => new Date(verified + n * 86_400_000).toISOString().slice(0, 10);
    const entryOn = (today: string) =>
      (JSON.parse(run('--today', today, '--json')) as Entry[]).find((e) => e.slug === first.slug)!;

    expect(entryOn(day(120))).toMatchObject({ ageDays: 120, stale: false });
    expect(entryOn(day(121))).toMatchObject({ ageDays: 121, stale: true });
  });

  it('prints nothing when every page is fresh, and a list naming the stale ones otherwise', () => {
    const oldest = comparisons.map((c) => c.lastVerified).sort()[0];
    expect(run('--today', oldest)).toBe('');

    const body = run('--today', '2999-01-01');
    for (const { slug } of comparisons) {
      expect(body).toContain(`- \`${slug}\`: last verified`);
    }
    expect(body).toContain('marketing');
  });

  it.each(['yesterday', '2026-02-30'])('refuses %s rather than guessing a date', (today) => {
    expect(() =>
      execFileSync(process.execPath, [script, '--today', today], { stdio: 'pipe' })
    ).toThrow(/YYYY-MM-DD/);
  });
});
