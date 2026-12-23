/**
 * The verdict engine against recorded data (plan §4.4, the phase-1 exit gate).
 *
 * The three backfilled ledger entries are the only past pipeline changes with a
 * quantified hypothesis and a measured outcome. Their inputs were recorded from
 * the GitHub API on 2026-09-19 (fixtures/real-verdict-inputs.json says exactly
 * how) and are replayed here through the real engine, against the real ledger
 * entries and the real ci/ hand files.
 *
 * What the plan expected and what the data says differ, and the test pins the
 * data: #1135 is partial, as expected; #1391 is partial rather than held (queue
 * leg p50 12.2 min against a 10-minute target); #1246 is partial rather than failed,
 * because its recorded metric (queue wait) did improve, while its SLO
 * (wasted-queue-builds) got several times worse, which the verdict reports
 * beside it. That is the case the SLO column exists for.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { emptySnapshot, gateKey, type DesktopReleaseRun, type Snapshot } from '../data.ts';
import type { Merge, ReleaseContents } from '../release-facts.ts';
import { readLedger } from '../ledger.ts';
import { loadHandFiles } from '../load.ts';
import { effectiveLedger } from '../steward.ts';
import { addDays, dayOf, daysBetween, secondOfDay } from '../time.ts';
import { computeVerdict, seriesFrom, type LedgerEntry } from '../verdicts.ts';

const REPO = path.resolve(import.meta.dirname, '..', '..', '..', '..');
const { files } = loadHandFiles(REPO);
const ledger = readLedger(REPO, files!);

interface Inputs {
  merged_at: Record<string, string>;
  prs: [number, string, number, number | null, number | null, [string, number][]][];
  builds: Record<string, [number, number]>;
  jobs: Record<string, [string, number, string][]>;
}
const rec = JSON.parse(
  readFileSync(path.join(import.meta.dirname, 'fixtures', 'real-verdict-inputs.json'), 'utf8')
) as Inputs;

/** One snapshot per recorded day, built from the recorded rows the way collect would fill it. */
function recordedSnapshots(): Map<string, Snapshot> {
  const days = new Map<string, Snapshot>();
  const get = (d: string) => {
    let s = days.get(d);
    if (!s) {
      s = emptySnapshot(d, `${d}T23:59:59Z`, 700);
      s.complete = true;
      s.healthy = true;
      days.set(d, s);
    }
    return s;
  };
  for (const d of daysBetween('2026-08-10', '2026-09-14')) get(d);
  for (const [n, mergedAt, lead, wait, clean, ejections] of rec.prs) {
    const s = get(dayOf(new Date(mergedAt)));
    const at = secondOfDay(mergedAt);
    s.counts.merged_prs += 1;
    s.series.lead_time_min.push([at, lead]);
    if (wait !== null) s.series.queue_wait_min.push([at, wait]);
    if (clean !== null) s.series.queue_build_min.push([at, clean]);
    if (ejections.length && wait !== null) s.series.queue_wait_ejected_min.push([at, wait]);
    for (const [, newCommit] of ejections) {
      s.counts.ejections_failed_checks += 1;
      if (!newCommit) s.counts.wasted_ejections += 1;
    }
    void n;
  }
  // Only the count of non-cancelled builds is recorded (wasted-queue-builds'
  // denominator), so these stand-ins carry no green/red split.
  for (const [d, [total, cancelled]] of Object.entries(rec.builds)) {
    const s = get(d);
    for (let i = 0; i < total; i++) {
      s.queue_builds.push({
        sha: `${d}-${i}`,
        pr: null,
        created_at: `${d}T12:00:00Z`,
        outcome: i < cancelled ? 'cancelled' : 'green',
        failed_gates: [],
      });
    }
  }
  for (const [gate, rows] of Object.entries(rec.jobs)) {
    for (const [completedAt, seconds, event] of rows) {
      const g = (get(dayOf(new Date(completedAt))).gates[gateKey(gate, event)] ??= {
        durations: [],
        conclusions: {},
        retried: 0,
        runs: 0,
      });
      g.durations.push([secondOfDay(completedAt), seconds]);
      g.runs += 1;
      g.conclusions.success = (g.conclusions.success ?? 0) + 1;
    }
  }
  return days;
}

const snaps = recordedSnapshots();
const series = seriesFrom(
  (days) => days.flatMap((d) => (snaps.has(d) ? [snaps.get(d)!] : [])),
  () => []
);
const mergedAt = new Map(Object.entries(rec.merged_at).map(([k, v]) => [Number(k), v]));
const NOW = new Date('2026-09-19T05:00:00Z');
const entry = (id: string) => ledger.find((e) => e.id === id)!;
// #1391's entry was closed as withdrawn on 2026-10-01 (261001-130114) with the
// shards kept; it is judged here as it was while active.
const shards = (): LedgerEntry => ({ ...entry('260830-213616'), status: 'active' });

function verdict(e: LedgerEntry, pool: readonly LedgerEntry[] = [e], now = NOW) {
  return computeVerdict({ entry: e, mergedAt, ledger: pool, files: files!, series, now })!;
}

describe('verdicts on the recorded backfill fixtures', () => {
  it('finds the three backfilled entries in ci/ledger', () => {
    for (const id of ['260819-235925', '260824-121951', '260830-213616'])
      expect(entry(id)?.hypothesis).toBeDefined();
  });

  it('#1391 (queue test sweep in four shards): partial, 26 -> 12.2 min on the queue leg against a 10-minute target', () => {
    const v = verdict(shards());
    expect(v.verdict).toBe('partial');
    // test-shard did not exist before #1391, so the ledger's baseline stands in.
    expect(v.before.n).toBe(0);
    expect(v.baseline).toEqual({ value: 26, source: 'ledger' });
    expect(v.metric).toBe('gate.wf.test.test-shard.duration_p50@merge_group');
    expect(v.after).toMatchObject({ n: 239, value: 12.2 });
    expect(v.reason).toContain('did not reach it');
  });

  it('#1135 (browser suite in three shards): partial, 43 -> 18.5 min against a 17-minute target', () => {
    const v = verdict(entry('260819-235925'));
    expect(v.verdict).toBe('partial');
    expect(v.baseline).toEqual({ value: 43, source: 'ledger' });
    expect(v.before.n).toBe(0);
    expect(v.after).toMatchObject({ n: 241, value: 18.5 });
  });

  it('#1135 written as proposed with no prs: no verdict alone, the same verdict once its landing PR resolves', () => {
    const authored: LedgerEntry = { ...entry('260819-235925'), status: 'proposed', prs: [] };
    expect(verdict(authored) as unknown).toBeNull();
    const [effective] = effectiveLedger([authored], new Map([[authored.id, { pr: 1135 }]]));
    expect(effective).toMatchObject({ status: 'active', prs: [1135] });
    const v = verdict(effective!);
    expect(v.verdict).toBe('partial');
    expect(v.prs).toEqual([1135]);
    expect(v.anchor).toBe(mergedAt.get(1135));
    expect(v.after).toMatchObject({ n: 241, value: 18.5 });
  });

  it('#1246 (heavy suites to the queue): partial on queue wait, while wasted-queue-builds got worse', () => {
    const v = verdict(entry('260824-121951'));
    expect(v.verdict).toBe('partial');
    // The before-window had enough data, so it is the baseline, not the ledger's 120.
    expect(v.baseline.source).toBe('before-window');
    expect(v.baseline.value).toBe(41.6);
    expect(v.before.n).toBe(158);
    expect(v.after).toMatchObject({ n: 405, value: 33 });
    expect(v.slo).toMatchObject({ id: 'wasted-queue-builds', movement: 'worse' });
    expect(v.slo).toMatchObject({ before: 0.0367, after: 0.1931 });
  });

  it('#1246 with a planted same-week confounder on the same gate: inconclusive, naming it', () => {
    const e = entry('260824-121951');
    const planted: LedgerEntry = {
      ...e,
      id: '260826-090000',
      title: 'planted',
      prs: [99999],
      gates: ['wf.test.test'],
    };
    const merged = new Map([...mergedAt, [99999, '2026-08-26T09:00:00Z']]);
    const v = computeVerdict({
      entry: e,
      mergedAt: merged,
      ledger: [e, planted],
      files: files!,
      series,
      now: NOW,
    })!;
    expect(v.verdict).toBe('inconclusive');
    expect(v.confounders).toEqual(['260826-090000']);
    expect(v.reason).toContain('260826-090000');
  });

  it('against the whole real ledger, #1135 and #1246 confound each other in turn', () => {
    // #1246 changed browser-test inside #1135's after-window, and #1391 changed
    // test inside #1246's. The rule says inconclusive, and it is right to.
    // #1391's entry is withdrawn in the real ledger, with its PR merged and the
    // shards kept, so it still confounds: the gate change happened.
    expect(entry('260830-213616').status).toBe('withdrawn');
    expect(verdict(entry('260819-235925'), ledger)).toMatchObject({
      verdict: 'inconclusive',
      confounders: ['260824-121951'],
    });
    expect(verdict(entry('260824-121951'), ledger)).toMatchObject({
      verdict: 'inconclusive',
      confounders: ['260830-213616'],
    });
    expect(verdict(shards(), ledger).verdict).toBe('partial');
  });

  it('is pending until the after-window closes, and says when', () => {
    const v = verdict(shards(), undefined, new Date('2026-09-10T00:00:00Z'));
    expect(v.verdict).toBe('pending');
    expect(v.reason).toContain(addDays('2026-08-30', 15));
  });
});

describe('verdict rules on synthetic data', () => {
  const base = shards();
  const withTarget = (target: number): LedgerEntry => ({
    ...base,
    hypothesis: { ...base.hypothesis!, target },
  });

  it('verified when the after-window reaches the target', () => {
    expect(verdict(withTarget(12.5)).verdict).toBe('verified');
  });

  it('failed when it moved less than halfway', () => {
    // 26 -> 12.2 toward a target of 0: 53% of the way is partial; toward -5 (impossible, but a
    // clean way to move the halfway line past 12.2) it is under half.
    expect(verdict(withTarget(0)).verdict).toBe('partial');
    expect(verdict(withTarget(-5)).verdict).toBe('failed');
  });

  it('inconclusive when the after-window sample is below the minimum', () => {
    // Every day collected, and nothing in them.
    const thin = { snapshots: () => [], local: () => [], covered: () => true };
    const v = computeVerdict({
      entry: base,
      mergedAt,
      ledger: [base],
      files: files!,
      series: thin,
      now: NOW,
    })!;
    expect(v.verdict).toBe('inconclusive');
    expect(v.reason).toContain('n=0');
  });

  it('waits (pending) while after-window days are still to be collected, and gives up only past retention', () => {
    const gap = (day: string) =>
      seriesFrom(
        (days) => days.flatMap((d) => (d !== day && snaps.has(d) ? [snaps.get(d)!] : [])),
        () => []
      );
    const at = (now: string) =>
      computeVerdict({
        entry: base,
        mergedAt,
        ledger: [base],
        files: files!,
        series: gap('2026-09-05'),
        now: new Date(now),
      })!;
    expect(at('2026-09-19T05:00:00Z')).toMatchObject({ verdict: 'pending' });
    expect(at('2026-09-19T05:00:00Z').reason).toContain('2026-09-05');
    // 90 days on, Actions no longer has the day: the verdict says so instead of guessing.
    expect(at('2026-12-10T05:00:00Z')).toMatchObject({ verdict: 'inconclusive' });
    expect(at('2026-12-10T05:00:00Z').reason).toContain('never collected');
  });

  it('no verdict for a proposed or withdrawn entry, a hygiene entry, or one whose PR has not merged', () => {
    const e = shards();
    for (const status of ['proposed', 'withdrawn'] as const)
      expect(
        computeVerdict({
          entry: { ...e, status },
          mergedAt,
          ledger,
          files: files!,
          series,
          now: NOW,
        })
      ).toBeNull();
    expect(
      computeVerdict({
        entry: { ...e, hypothesis: undefined },
        mergedAt,
        ledger,
        files: files!,
        series,
        now: NOW,
      })
    ).toBeNull();
    expect(
      computeVerdict({
        entry: { ...e, prs: [424242] },
        mergedAt,
        ledger,
        files: files!,
        series,
        now: NOW,
      })
    ).toBeNull();
  });
});

describe('tracked.time-to-detect: what the main canary buys', () => {
  const ANCHOR = '2026-09-01T00:00:00Z';
  const canaryEntry: LedgerEntry = {
    id: '260901-000000',
    title: 'the main canary',
    kind: 'experiment',
    status: 'active',
    actor: 'agent',
    gates: [],
    prs: [900],
    hypothesis: {
      metric: 'tracked.time-to-detect',
      baseline: 20160,
      target: 720,
      after_days: 7,
    },
    'ratchet-release': [],
    'floor-release': [],
    'field-changes': [],
  };
  const anchored = new Map([[900, ANCHOR]]);

  /**
   * Seven days of canary results, `perDay` rounds a day of each workflow,
   * evenly spaced. The gap between rounds is 24/perDay hours.
   */
  function canaryDays(perDay: number, workflows = ['test.yml', 'browser-test.yml']): Snapshot[] {
    return Array.from({ length: 8 }, (_, i) => {
      const date = addDays('2026-09-01', i);
      const s = emptySnapshot(date, `${date}T23:00:00Z`, 700);
      s.complete = true;
      s.healthy = true;
      s.health.ok = true;
      for (const workflow of workflows)
        for (let k = 0; k < perDay; k += 1) {
          const hour = String(Math.floor((24 / perDay) * k)).padStart(2, '0');
          s.canary.push({
            workflow,
            sha: `${date}-${k}`.slice(0, 12),
            event: 'schedule',
            started: `${date}T${hour}:00:00Z`,
            done: `${date}T${hour}:30:00Z`,
            red: false,
          });
        }
      return s;
    });
  }

  const verdictOn = (snapshots: Snapshot[]) =>
    computeVerdict({
      entry: canaryEntry,
      mergedAt: anchored,
      ledger: [canaryEntry],
      files: files!,
      series: seriesFrom(
        (days) => snapshots.filter((s) => days.includes(s.date)),
        () => []
      ),
      now: new Date('2026-09-20T05:00:00Z'),
    })!;

  it('measures from the previous run s START, per workflow, not across workflows', () => {
    // Four rounds a day of each of two workflows, each run half an hour long:
    // the hiding window per workflow is 6 h of gap PLUS the earlier run s own
    // 30 minutes, because that run tested the tree it checked out at its
    // start. 390, not 360. It stays 390 whatever the second workflow does — an
    // interleaved 3 h would be a lie about either one s blind spot.
    const v = verdictOn(canaryDays(4));
    expect(v.after.value).toBe(390);
    expect(v.verdict).toBe('verified');
  });

  it('does not read green when the schedule thins out, which is the whole risk being tested', () => {
    // One round a day: a break can hide 24.5 h, twice the 12 h target. Against
    // a baseline of "never ran against main at all" that is `partial` — a real
    // improvement that missed, which is the honest answer, and the one that
    // says the crons were throttled rather than that the canary works.
    const v = verdictOn(canaryDays(1));
    expect(v.after.value).toBe(1470);
    expect(v.verdict).toBe('partial');
  });

  it('is inconclusive rather than green when the canary stopped running', () => {
    // No results at all reads as no data, never as "nothing was detected late".
    const v = verdictOn(canaryDays(0));
    expect(v.after.value).toBeNull();
    expect(v.verdict).toBe('inconclusive');
  });
});

describe('tracked.repeat-ejections: queue builds spent re-learning a failure', () => {
  const entry: LedgerEntry = {
    id: '260901-000001',
    title: 'merge-tail stops re-arming a repeat', // merge-wording-allow: a dated ledger title as fixture data
    kind: 'incident-fix',
    status: 'active',
    actor: 'agent',
    gates: [],
    prs: [901],
    hypothesis: { metric: 'tracked.repeat-ejections', baseline: 11.5, target: 6, after_days: 7 },
    'ratchet-release': [],
    'floor-release': [],
    'field-changes': [],
  };

  /** Eight days from 2026-09-01; `repeats(i)` is day i's count, undefined for a day never measured. */
  function days(repeats: (i: number) => number | undefined): Snapshot[] {
    return Array.from({ length: 8 }, (_, i) => {
      const date = addDays('2026-09-01', i);
      const s = emptySnapshot(date, `${date}T23:00:00Z`, 700);
      s.complete = true;
      s.healthy = true;
      s.counts.ejections_failed_checks = 4;
      const r = repeats(i);
      if (r !== undefined) s.counts.repeat_ejections = r;
      return s;
    });
  }

  const verdictOn = (snapshots: Snapshot[]) =>
    computeVerdict({
      entry,
      mergedAt: new Map([[901, '2026-09-01T00:00:00Z']]),
      ledger: [entry],
      files: files!,
      series: seriesFrom(
        (d) => snapshots.filter((s) => d.includes(s.date)),
        () => []
      ),
      now: new Date('2026-09-20T05:00:00Z'),
    })!;

  it('reads repeats per 7 days over the ejections of the measured days', () => {
    const v = verdictOn(days(() => 1));
    expect(v.after).toMatchObject({ n: 28, value: 7 });
    expect(v.verdict).toBe('partial');
  });

  it('leaves out a day that was never measured instead of reading it as none', () => {
    // Days 0-6 are the after-window. Two of them have no count: the rate is
    // over the five that do, not diluted to 5/7 of it.
    const v = verdictOn(days((i) => (i === 1 || i === 2 ? undefined : 1)));
    expect(v.after).toMatchObject({ n: 20, value: 7 });
  });

  it('has no value at all when no day in the window was measured', () => {
    const v = verdictOn(days(() => undefined));
    expect(v.after.value).toBeNull();
    expect(v.verdict).toBe('inconclusive');
  });
});

describe('tracked.desktop-release-wall-clock: tag push to published release', () => {
  const entry: LedgerEntry = {
    id: '260901-000002',
    title: 'desktop release on one runner',
    kind: 'experiment',
    status: 'active',
    actor: 'agent',
    gates: [],
    prs: [902],
    hypothesis: {
      metric: 'tracked.desktop-release-wall-clock',
      baseline: 45,
      target: 15,
      after_days: 7,
    },
    'ratchet-release': [],
    'floor-release': [],
    'field-changes': [],
  };
  const plus = (iso: string, minutes: number) =>
    new Date(Date.parse(iso) + minutes * 60_000).toISOString().replace('.000Z', 'Z');
  /** A run; `minutes` after it the ref's release was published, or null for none at collect time. */
  const push = (
    ref: string,
    started: string,
    minutes: number | null,
    event = 'push'
  ): DesktopReleaseRun => ({
    ref,
    event,
    started,
    published_at: minutes === null ? null : plus(started, minutes),
  });

  /**
   * Snapshots 2026-08-24 to 2026-09-09, each holding the runs that started on
   * it. The merge is 2026-09-01T00:00Z, so the before-window is 08-25..08-31
   * and the after-window 09-01..09-07.
   */
  function days(
    runs: DesktopReleaseRun[],
    opts: {
      measured?: (date: string) => boolean;
      releases?: { tag: string; published_at: string }[];
    } = {}
  ): Snapshot[] {
    return daysBetween('2026-08-24', '2026-09-09').map((date) => {
      const s = emptySnapshot(date, `${addDays(date, 1)}T05:00:00Z`, 700);
      s.complete = true;
      s.healthy = true;
      s.health.ok = true;
      if (opts.measured?.(date) ?? true)
        s.desktop_release_runs = runs.filter((r) => r.started.startsWith(date));
      s.releases = (opts.releases ?? []).filter((r) => r.published_at.startsWith(date));
      return s;
    });
  }

  const verdictOn = (snapshots: Snapshot[]) =>
    computeVerdict({
      entry,
      mergedAt: new Map([[902, '2026-09-01T00:00:00Z']]),
      ledger: [entry],
      files: files!,
      series: seriesFrom(
        (d) => snapshots.filter((s) => d.includes(s.date)),
        () => []
      ),
      now: new Date('2026-09-20T05:00:00Z'),
    })!;

  it('reads p50 minutes over the tags pushed inside the window, cut at the merge instant', () => {
    // Eleven tags in the after-window at 10, 12, ... 30 minutes: p50 is 20.
    const after = Array.from({ length: 11 }, (_, i) =>
      push(`v1.1.${i}`, `2026-09-0${1 + (i % 7)}T1${i % 10}:00:00Z`, 10 + 2 * i)
    );
    const v = verdictOn(
      days([
        ...after,
        // One minute before the merge: the before-window's, not the after-window's.
        push('v1.0.9', '2026-08-31T23:59:00Z', 100),
        // Past the after-window's end.
        push('v1.2.0', '2026-09-08T12:00:00Z', 500),
      ])
    );
    expect(v.after).toMatchObject({ n: 11, value: 20 });
    expect(v.before).toMatchObject({ n: 1, value: 100 });
    // Before-window is under min_n, so the ledger's 45 is the baseline; 20 is past halfway to 15.
    expect(v.baseline).toEqual({ value: 45, source: 'ledger' });
    expect(v.verdict).toBe('partial');
  });

  it('times a tag from its EARLIEST push run, once, even across the merge instant', () => {
    const v = verdictOn(
      days([
        push('v1.3.0', '2026-09-03T10:00:00Z', 90),
        push('v1.3.0', '2026-09-03T11:00:00Z', 30),
        // First pushed before the merge and re-run after it: it belongs to the before-window only.
        push('v1.4.0', '2026-08-31T23:30:00Z', 75),
        push('v1.4.0', '2026-09-01T00:30:00Z', 15),
      ])
    );
    expect(v.after).toMatchObject({ n: 1, value: 90 });
    expect(v.before).toMatchObject({ n: 1, value: 75 });
  });

  it('leaves out a release published more than 24 hours after its run started', () => {
    const v = verdictOn(
      days([
        push('v0.95.0', '2026-09-02T10:00:00Z', 1588),
        push('v0.94.0', '2026-09-04T10:00:00Z', 45.4),
      ])
    );
    expect(v.after).toMatchObject({ n: 1, value: 45.4 });
  });

  it('never counts a dispatch, a draft, or a push that is not a release tag', () => {
    const v = verdictOn(
      days([
        push('v2.0.0', '2026-09-02T10:00:00Z', 5, 'workflow_dispatch'),
        push('v2.1.0', '2026-09-03T10:00:00Z', null),
        push('main', '2026-09-04T10:00:00Z', 5),
        push('v2.2.0', '2026-09-05T10:00:00Z', 20),
      ])
    );
    expect(v.after).toMatchObject({ n: 1, value: 20 });
  });

  it('finds a release published after its run s day was collected in the next day s releases', () => {
    const v = verdictOn(
      days([push('v2.3.0', '2026-09-02T23:00:00Z', null)], {
        releases: [{ tag: 'v2.3.0', published_at: '2026-09-03T01:00:00Z' }],
      })
    );
    expect(v.after).toMatchObject({ n: 1, value: 120 });
  });

  it('reads a window of days collected before it existed as not measured, never as 0', () => {
    const v = verdictOn(days([], { measured: (d) => d >= '2026-09-01' }));
    expect(v.before).toMatchObject({ n: 0, value: null });
    expect(v.after).toMatchObject({ n: 0, value: null });
    const none = verdictOn(days([], { measured: () => false }));
    expect(none.after).toMatchObject({ n: 0, value: null });
    expect(none.verdict).toBe('inconclusive');
  });
});

describe('tracked.merged-to-released: merge to the first release that holds it', () => {
  const entry: LedgerEntry = {
    id: '260901-000003',
    title: 'release daily',
    kind: 'experiment',
    status: 'active',
    actor: 'agent',
    gates: [],
    prs: [903],
    hypothesis: { metric: 'tracked.merged-to-released', baseline: 24, target: 12, after_days: 7 },
    'ratchet-release': [],
    'floor-release': [],
    'field-changes': [],
  };
  const hoursBefore = (iso: string, h: number) =>
    new Date(Date.parse(iso) - h * 3_600_000).toISOString().replace('.000Z', 'Z');
  const release = (tag: string, published_at: string, shas: string[]): ReleaseContents => ({
    tag,
    published_at,
    base: 'v0.0.0',
    shas,
  });

  /**
   * Snapshots 2026-08-24 to 2026-09-09; each merge sits on its merge day and
   * each release on its publication day. The merge is 2026-09-01T00:00Z, so
   * the before-window is 08-25..08-31 and the after-window 09-01..09-07.
   */
  function days(
    merges: Merge[],
    releases: ReleaseContents[],
    measured: (date: string) => boolean = () => true
  ): Snapshot[] {
    return daysBetween('2026-08-24', '2026-09-09').map((date) => {
      const s = emptySnapshot(date, `${addDays(date, 1)}T05:00:00Z`, 700);
      s.complete = true;
      s.healthy = true;
      s.health.ok = true;
      if (measured(date)) {
        s.merges = merges.filter((m) => m.at.startsWith(date));
        s.release_contents = releases.filter((r) => r.published_at.startsWith(date));
      }
      return s;
    });
  }

  const verdictOn = (snapshots: Snapshot[]) =>
    computeVerdict({
      entry,
      mergedAt: new Map([[903, '2026-09-01T00:00:00Z']]),
      ledger: [entry],
      files: files!,
      series: seriesFrom(
        (d) => snapshots.filter((s) => d.includes(s.date)),
        () => []
      ),
      now: new Date('2026-09-20T05:00:00Z'),
    })!;

  const R1 = '2026-09-03T12:00:00Z';
  const R0 = '2026-08-30T12:00:00Z';
  // Eleven PRs merged 1 to 11 hours before R1, one merged three days before it
  // (before the window opens, still found), and one cherry-picked into R0 that
  // R1 holds again by ancestry.
  const merges: Merge[] = [
    ...Array.from({ length: 11 }, (_, i) => ({
      pr: 100 + i,
      sha: `a${i}`,
      at: hoursBefore(R1, i + 1),
    })),
    { pr: 200, sha: 'b0', at: '2026-08-31T12:00:00Z' },
    { pr: 201, sha: 'c0', at: hoursBefore(R0, 12) },
    { pr: 202, sha: 'c1', at: hoursBefore(R0, 24) },
  ];
  const releases = [
    release('v1.0.1', R0, ['c0', 'c1']),
    // `d0` has no recorded merge (a direct push): no sample.
    release('v1.1.0', R1, [...merges.slice(0, 12).map((m) => m.sha), 'c1', 'd0']),
  ];

  it('reads p50 hours over the PRs shipped inside the window, each in its first release', () => {
    const v = verdictOn(days(merges, releases));
    // 1..11 and 72 hours: p50 6.5. c1 shipped in v1.0.1 first, so it is the before-window's.
    expect(v.after).toMatchObject({ n: 12, value: 6.5 });
    expect(v.before).toMatchObject({ n: 2, value: 18 });
    expect(v.baseline).toEqual({ value: 24, source: 'ledger' });
    expect(v.verdict).toBe('verified');
  });

  it('reads a window with no release contents recorded as not measured, never as 0', () => {
    const v = verdictOn(days(merges, releases, () => false));
    expect(v.after).toMatchObject({ n: 0, value: null });
    expect(v.verdict).toBe('inconclusive');
  });
});
