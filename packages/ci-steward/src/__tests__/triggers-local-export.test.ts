/**
 * A stopped local export is amber, never red (ledger 261208-190000): the export comes from one
 * laptop and gates nothing, so triage reports the newest day's stopped-export warning as one
 * amber `collector-health:local-export` trigger, beside the red `collector-health` one when the
 * collector also failed. In its own file because triggers.test.ts is past the line limit.
 */
import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { emptySnapshot, type Latest, type Snapshot } from '../data.ts';
import { isLocalExportStopped } from '../local-health.ts';
import { loadHandFiles } from '../load.ts';
import { addDays } from '../time.ts';
import { triage, type TriageInput, type Triggers } from '../triggers.ts';
import { loadWorkflows } from '../workflows.ts';
import { baseSpec, writeRepo } from './fixture.ts';

const TODAY = '2026-09-19';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const STOPPED =
  'The local export from clone clone-a is 5 days old (last 2026-09-14) and no clone exported in the last 3 days; local-commit and local-push are going stale.';

function snap(date: string, over: Partial<Snapshot> = {}): Snapshot {
  const s = emptySnapshot(date, `${date}T06:00:00Z`, 700);
  return { ...s, complete: true, healthy: true, health: { ...s.health, ok: true }, ...over };
}
const stoppedDay = (date: string) =>
  snap(date, { health: { ...snap(date).health, warnings: [STOPPED, 'a thin sample'] } });

function input(snapshots: Snapshot[]): TriageInput {
  const dir = writeRepo(baseSpec());
  dirs.push(dir);
  const latest: Latest = {
    schema: 1,
    date: TODAY,
    collected_at: `${TODAY}T05:00:00Z`,
    snapshot: `snapshots/${TODAY}.json`,
    report_ref: null,
    healthy: true,
    failures: [],
    warnings: [],
    api_calls: 40,
    slos: [],
    constraint: { tier: 'none', id: null, reason: 'nothing' },
    local_breaches: [],
    safeguards_ok: true,
  };
  return {
    files: loadHandFiles(dir).files!,
    workflows: loadWorkflows(dir, '.github/workflows', () => undefined),
    ledger: [],
    verdicts: [],
    latest,
    snapshots,
    prior: null,
    now: new Date(`${TODAY}T05:00:00Z`),
  };
}
const ids = (t: Triggers) => t.open.map((x) => x.id);

describe('a stopped local export', () => {
  it('is named by the stopped-export marker, and an old hostname beside a fresh clone is not', () => {
    expect(isLocalExportStopped(STOPPED)).toBe(true);
    expect(
      isLocalExportStopped(
        'The local export from clone clone-dead is 5 days old (last 2026-09-14), but clone-live exported fresh; most likely the same machine under a new hostname. It retires after 14 days.'
      )
    ).toBe(false);
  });

  it('is one amber trigger from the newest day, and clears the day an export runs again', () => {
    const t = triage(input([snap(addDays(TODAY, -1)), stoppedDay(TODAY)]));
    expect(ids(t)).toEqual(['collector-health:local-export']);
    expect(t.open[0]!.severity).toBe('amber');
    expect(t.open[0]!.what).toContain('clone-a is 5 days old');
    expect(ids(triage(input([stoppedDay(addDays(TODAY, -1)), snap(TODAY)])))).toEqual([]);
  });

  it('sits beside a real collector failure, which stays red', () => {
    const failed = snap(addDays(TODAY, -1), {
      healthy: false,
      health: { ...emptySnapshot('x', 'x', 0).health, failures: ['a drifted ruleset'] },
    });
    const t = triage(input([failed, stoppedDay(TODAY)]));
    expect(ids(t).sort()).toEqual(['collector-health', 'collector-health:local-export']);
    expect(t.open.find((x) => x.id === 'collector-health')!.severity).toBe('red');
  });
});
