/**
 * The run-level series of one day, computed from its workflow runs alone:
 * pr-feedback, queue builds and their outcome, commits on the default branch,
 * and the automated review's completions and recoveries.
 */
import {
  CANARY_EVENTS,
  type CanaryRun,
  type DesktopReleaseRun,
  type MainCommit,
  type QueueBuild,
  type Snapshot,
  type TimedSample,
} from './data.ts';
import { minutesBetween, round, secondOfDay } from './time.ts';

/** One workflow run, trimmed to what the collector reads. */
export interface Run {
  id: number;
  path: string;
  event: string;
  status: string;
  conclusion: string | null;
  created_at: string;
  updated_at: string;
  run_attempt: number;
  /** When the latest attempt started; absent from older recordings, so `created_at` stands in. */
  run_started_at?: string;
  /** Who started the latest attempt (`triggering_actor.login`); absent from older recordings. */
  triggering_actor?: string;
  /** The PR numbers GitHub links the run to; emptied once the PR merges. */
  pull_requests?: number[];
  head_branch: string | null;
  head_sha: string;
  /**
   * A rolling-bisect run (DOR-5122): a `workflow_dispatch` on main titled
   * `bisect <sha> for run <id>` that tests an older merge, not main's head.
   */
  bisect?: true;
}

/** Conclusions that count as a failure. */
export const FAILED = new Set(['failure', 'timed_out', 'startup_failure']);
const QUEUE_REF = /^gh-readonly-queue\/[^/]+\/pr-(\d+)-/;

/**
 * One raw run from the Actions API, trimmed to the fields the collector reads.
 *
 * @param r - A `workflow_runs` element.
 */
export function trimRun(r: Record<string, unknown>): Run {
  return {
    id: Number(r.id),
    path: String(r.path ?? ''),
    event: String(r.event ?? ''),
    status: String(r.status ?? ''),
    conclusion: typeof r.conclusion === 'string' ? r.conclusion : null,
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
    run_attempt: Number(r.run_attempt ?? 1),
    ...(typeof r.run_started_at === 'string' ? { run_started_at: r.run_started_at } : {}),
    ...triggeringActor(r),
    ...pullRequests(r),
    head_branch: typeof r.head_branch === 'string' ? r.head_branch : null,
    head_sha: String(r.head_sha),
    ...(/^bisect [0-9a-f]{40} for run \d+$/.test(String(r.display_title ?? ''))
      ? { bisect: true as const }
      : {}),
  };
}

function triggeringActor(r: Record<string, unknown>): { triggering_actor?: string } {
  const a = r.triggering_actor;
  const login =
    typeof a === 'object' && a !== null ? (a as Record<string, unknown>).login : undefined;
  return typeof login === 'string' ? { triggering_actor: login } : {};
}

function pullRequests(r: Record<string, unknown>): { pull_requests?: number[] } {
  if (!Array.isArray(r.pull_requests)) return {};
  const nums = r.pull_requests
    .map((p) =>
      typeof p === 'object' && p !== null ? Number((p as { number?: unknown }).number) : NaN
    )
    .filter((n) => Number.isInteger(n) && n > 0);
  return { pull_requests: nums };
}

function groupBy<T>(xs: readonly T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of xs) {
    const k = key(x);
    const list = m.get(k);
    if (list) list.push(x);
    else m.set(k, [x]);
  }
  return m;
}

/** The earliest run of each workflow among a SHA's runs. */
function earliestPerWorkflow(runs: readonly Run[]): Map<string, Run> {
  const m = new Map<string, Run>();
  for (const r of runs) {
    const cur = m.get(r.path);
    if (!cur || r.created_at < cur.created_at) m.set(r.path, r);
  }
  return m;
}

/**
 * The required workflows that actually ran on an event that day. The required
 * set changes over time, so a backfilled day is judged by what was required
 * and running then, not by today's list.
 */
function requiredSeen(runs: readonly Run[], required: readonly string[], event: string): string[] {
  const seen = new Set(runs.filter((r) => r.event === event).map((r) => r.path));
  return required.filter((p) => seen.has(p));
}

/**
 * pr-feedback samples: per PR head SHA that ran every required workflow the
 * day's pull requests ran, and whose first run of each went green on its first
 * attempt, the minutes from the first required run created to the last one
 * finished.
 */
export function prFeedback(runs: readonly Run[], requiredAll: readonly string[]): TimedSample[] {
  const out: TimedSample[] = [];
  const required = requiredSeen(runs, requiredAll, 'pull_request');
  const pr = runs.filter((r) => r.event === 'pull_request' && required.includes(r.path));
  for (const shaRuns of groupBy(pr, (r) => r.head_sha).values()) {
    const first = earliestPerWorkflow(shaRuns);
    if (required.length === 0 || first.size !== required.length) continue;
    const rs = [...first.values()];
    if (
      rs.some((r) => r.status !== 'completed' || r.conclusion !== 'success' || r.run_attempt !== 1)
    )
      continue;
    const start = rs.map((r) => r.created_at).sort()[0]!;
    const end = rs
      .map((r) => r.updated_at)
      .sort()
      .at(-1)!;
    out.push([secondOfDay(start), round(minutesBetween(start, end), 1)]);
  }
  return out;
}

/** Queue builds: one per `gh-readonly-queue/*` head SHA, judged over the required workflows. */
export function queueBuilds(
  runs: readonly Run[],
  required: readonly string[],
  failedGates: ReadonlyMap<string, string[]>
): QueueBuild[] {
  const mg = runs.filter((r) => r.event === 'merge_group');
  const out: QueueBuild[] = [];
  for (const [sha, rs] of groupBy(mg, (r) => r.head_sha)) {
    const req = rs.filter((r) => required.includes(r.path));
    if (req.length === 0) continue;
    const latest = new Map<string, Run>();
    for (const r of req) {
      const cur = latest.get(r.path);
      if (!cur || r.run_attempt > cur.run_attempt || r.created_at > cur.created_at)
        latest.set(r.path, r);
    }
    const ls = [...latest.values()];
    let outcome: QueueBuild['outcome'];
    // Judged over the required workflows that ran for this build: the required
    // set has changed over time, and a backfilled day predates today's.
    if (ls.some((r) => r.status === 'completed' && FAILED.has(r.conclusion ?? ''))) outcome = 'red';
    else if (ls.some((r) => r.conclusion === 'cancelled')) outcome = 'cancelled';
    else if (ls.every((r) => r.status === 'completed' && r.conclusion === 'success'))
      outcome = 'green';
    else outcome = 'pending';
    const m = QUEUE_REF.exec(rs[0]!.head_branch ?? '');
    out.push({
      sha: sha.slice(0, 12),
      pr: m ? Number(m[1]) : null,
      created_at: rs.map((r) => r.created_at).sort()[0]!,
      outcome,
      failed_gates: failedGates.get(sha) ?? [],
    });
  }
  return out.sort((a, b) => a.created_at.localeCompare(b.created_at));
}

/** The workflow whose tag-push runs `tracked.desktop-release-wall-clock` times. */
export const DESKTOP_RELEASE_WORKFLOW = '.github/workflows/desktop-release.yml';

/**
 * The day's Desktop Release runs, each joined to the published GitHub Release
 * its ref names (`tracked.desktop-release-wall-clock`).
 *
 * Every run of the workflow is kept, dispatches included; which ones count is
 * the reader's rule (`desktopReleaseWallClock` in verdicts.ts), so the raw
 * runs on disk stay enough to change that rule without re-collecting.
 *
 * @param runs - The day's runs.
 * @param releases - The published (non-draft) releases read this run.
 */
export function desktopReleaseRuns(
  runs: readonly Run[],
  releases: readonly { tag: string; published_at: string }[]
): DesktopReleaseRun[] {
  const published = new Map(releases.map((r) => [r.tag, r.published_at]));
  return runs
    .filter((r) => r.path === DESKTOP_RELEASE_WORKFLOW && r.head_branch !== null)
    .map((r) => ({
      ref: r.head_branch!,
      event: r.event,
      started: r.created_at,
      published_at: published.get(r.head_branch!) ?? null,
    }))
    .sort((a, b) => a.started.localeCompare(b.started) || a.ref.localeCompare(b.ref));
}

/**
 * The day's completed main-canary runs: the required suites run against `main`
 * HEAD on a schedule, or dispatched by hand at the same legs.
 *
 * Only the workflows `ci/config.yaml`'s `canary.workflows` names are canary
 * runs. That list is not decoration: `ci-steward.yml`, `check-evals.yml` and
 * `security-codeql.yml` also run on `schedule` against `main`, and counting the
 * collector's own daily tick as a canary result would report the pipeline
 * healthy on the strength of the run that said so.
 *
 * A cancelled run is dropped rather than recorded green: a canary cancelled by
 * a newer one, or by a runner going away, proves nothing about `main`.
 *
 * @param runs - The day's runs.
 * @param defaultBranch - The branch the canary runs against.
 * @param workflows - Workflow file names that are canary legs.
 */
export function canaryRuns(
  runs: readonly Run[],
  defaultBranch: string,
  workflows: readonly string[]
): CanaryRun[] {
  const wanted = new Set(workflows);
  return runs
    .filter(
      (r) =>
        r.status === 'completed' &&
        CANARY_EVENTS.has(r.event) &&
        // A rolling-bisect dispatch tests an older merge, so its red is not main's.
        !r.bisect &&
        r.head_branch === defaultBranch &&
        wanted.has(r.path.slice(r.path.lastIndexOf('/') + 1)) &&
        r.conclusion !== 'cancelled' &&
        r.conclusion !== 'skipped'
    )
    .map((r) => ({
      workflow: r.path.slice(r.path.lastIndexOf('/') + 1),
      sha: r.head_sha.slice(0, 12),
      event: r.event,
      started: r.created_at,
      done: r.updated_at,
      red: FAILED.has(r.conclusion ?? ''),
    }))
    .sort((a, b) => a.done.localeCompare(b.done) || a.workflow.localeCompare(b.workflow));
}

/**
 * Commits on the default branch, whether their PUSH checks went red, and
 * which push workflow went which way (`mainEpisodes` closes a red spell only
 * when the workflow that failed goes green again).
 *
 * `push` only, deliberately, and the filter is load-bearing: the main canary
 * runs the same required workflows against the same branch on `schedule`, and
 * folding those in would redefine `main-green` in the middle of the experiment
 * that added them (plan §4.9, round-5 follow-up 4). The canary has its own
 * trigger and its own metric; this population stays what it always was.
 *
 * @param runs - The day's runs.
 * @param defaultBranch - The default branch.
 */
export function mainCommits(runs: readonly Run[], defaultBranch: string): MainCommit[] {
  const push = runs.filter((r) => r.event === 'push' && r.head_branch === defaultBranch);
  const out: MainCommit[] = [];
  for (const [sha, rs] of groupBy(push, (r) => r.head_sha)) {
    if (rs.some((r) => r.status !== 'completed')) continue;
    // Per workflow, the newest run decides: a re-run that went green is green.
    // A cancelled or skipped run says nothing about the tree, so it is left
    // out rather than read as green (it must not close a red spell).
    const newest = new Map<string, Run>();
    for (const r of rs) {
      const cur = newest.get(r.path);
      if (
        !cur ||
        r.created_at > cur.created_at ||
        (r.created_at === cur.created_at && r.id > cur.id)
      )
        newest.set(r.path, r);
    }
    const workflows: Record<string, boolean> = {};
    for (const [p, r] of [...newest].sort(([a], [b]) => a.localeCompare(b))) {
      if (r.conclusion === 'cancelled' || r.conclusion === 'skipped') continue;
      workflows[p.slice(p.lastIndexOf('/') + 1)] = FAILED.has(r.conclusion ?? '');
    }
    out.push({
      sha: sha.slice(0, 12),
      at: rs.map((r) => r.created_at).sort()[0]!,
      done: rs
        .map((r) => r.updated_at)
        .sort()
        .at(-1)!,
      red: rs.some((r) => FAILED.has(r.conclusion ?? '')),
      workflows,
    });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** review-completes and review-recovery, from the review workflow's runs keyed by head SHA. */
export function reviews(runs: readonly Run[], reviewWorkflow: string, snap: Snapshot): void {
  const rv = runs.filter(
    (r) =>
      r.path.endsWith(`/${reviewWorkflow}`) &&
      r.conclusion !== 'skipped' &&
      r.event.startsWith('pull_request')
  );
  snap.counts.review_runs = rv.length;
  for (const rs of groupBy(rv, (r) => r.head_sha).values()) {
    const sorted = [...rs].sort((a, b) => a.created_at.localeCompare(b.created_at));
    const first = sorted[0]!;
    if (first.status !== 'completed') continue;
    // A first review cancelled before it finished was superseded by a newer
    // push (or lost to the label race); the runs cannot tell which, and neither
    // is the review failing. Counted apart, outside the population.
    if (first.conclusion === 'cancelled') {
      snap.counts.review_cancelled += 1;
      continue;
    }
    snap.counts.review_shas += 1;
    if (first.conclusion === 'success') {
      snap.counts.review_first_ok += 1;
      continue;
    }
    const recovered = sorted.find((r) => r.conclusion === 'success');
    if (recovered) {
      snap.series.review_recovery_min.push([
        secondOfDay(first.updated_at),
        round(minutesBetween(first.updated_at, recovered.updated_at), 1),
      ]);
    }
  }
}
