/**
 * The known-failures list (DOR-5579, guardrail 3; Security's ruling of Dec 1).
 *
 * While main is red on a test, a merge-queue build that fails ONLY on that same
 * test, in the same way, is not blamed for main's break. `computeKnown` builds
 * the list once per queue build, in the planner job; `quarantine-gate --known`
 * reads it in each shard. Every other failure still fails.
 *
 * THE LIST IS EMPTY unless every one of these holds, and any error or doubt on
 * the way also gives an empty list, which means every test blocks as normal:
 *
 *  - the run is a `merge_group` build. The pull-request leg is not built (it
 *    waits on S7, the gate's KNOWN LIMIT);
 *  - main's active branch rules, read at run time, hold exactly one
 *    `merge_queue` rule, and its `grouping_strategy` is `ALLGREEN` (below).
 *    An unreadable answer or any other shape gives an empty list;
 *  - the queue entry's PR, found with main's `queue-repeat-guard.sh
 *    pr-from-ref`, comes from this repository, is not Dependabot's, and its
 *    change touches no dependency manifest, lockfile or patch (M3);
 *  - exactly one open issue titled `main is red: <workflow>`, labelled
 *    `main-red` and opened by `github-actions[bot]`, exists. Only those four
 *    facts and its creation time are read: never its body or comments (M5);
 *  - main's newest completed push run of the workflow, chosen by file path
 *    with `event == push`, `head_branch == main` and a head repository that is
 *    this repository, failed (M1), on its first attempt (`run_attempt == 1`).
 *    Its report artifacts are the only source of the list's contents (M5);
 *  - the red stretch began at most four hours ago (S2), measured from the
 *    earlier of the issue's creation and main's first red run after its last
 *    green one;
 *  - that run's report set is complete (S4): one report artifact per shard job
 *    `(i/N)` of its latest attempt, for i = 1..N with one N, plus one per extra
 *    report job that ran (test-binary, codex-sandbox), and no other.
 *
 * ENTRIES AHEAD IN THE QUEUE: this relies on the queue's ALLGREEN grouping
 * (ruleset 19893973), which `queueGrouping` reads before anything else. M3
 * reads only this entry's PR and `HEAD^1..HEAD`, not the entries ahead of it
 * in `merge_group.base_sha..HEAD`. Under ALLGREEN each
 * entry ahead has its own queue build, with its own list under the same M3
 * rules, and must pass for anything behind it to merge; if it fails, the queue
 * rebuilds the entries behind it without it. Under HEADGREEN a group merges on
 * its last entry's build alone, so switching (ledger 261031-091500) must first
 * extend M3 to every PR in `merge_group.base_sha..HEAD`. Until then a switch
 * empties every list.
 *
 * A RE-RUN SOURCE: the artifacts API names no attempt, so a report from an
 * earlier attempt cannot be told from one of the latest. A run with
 * `run_attempt` other than 1 gives an empty list.
 *
 * WHAT IT LISTS: tests whose every result in that run is `failed`, each with
 * its failure signature (S1). It never lists a test that passed or flaked
 * anywhere in the run, one whose failures disagree on a signature, or one on
 * Security's never-excuse rules (M2, `refusesFile`). A test file that is not
 * repo-relative refuses the whole list, and so do more than `KNOWN_CAP`
 * failures: main is then broadly broken, which is guardrail 2's job.
 *
 * No npm imports, here or below: the planner runs main's copy of this file
 * with no install (S3).
 */
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readReportsIn } from './flaky.ts';
import {
  ALARM_AUTHOR,
  ALARM_LABEL,
  DEPENDENCY_FILE,
  isRepoRelative,
  KNOWN_CAP,
  KNOWN_WINDOW_HOURS,
  KNOWN_WORKFLOWS,
  parseNeverExcuse,
  refusesFile,
  repoFile,
  type KnownEntry,
  type KnownList,
} from './known-list.ts';
import { testId, type Runner } from './test-id.ts';

export { readKnownList, type KnownEntry, type KnownList } from './known-list.ts';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const HOUR = 3_600_000;

/** What `computeKnown` needs from the world; every call may throw. */
export interface KnownDeps {
  /** GET a GitHub REST path and parse it. */
  api(path: string): unknown;
  /** Download a run's artifacts matching `pattern` into `dir`. */
  download(runId: number, pattern: string, dir: string): void;
  /** The PR number main's `queue-repeat-guard.sh pr-from-ref` reads from a ref, or null. */
  prFromRef(ref: string): string | null;
  /** For each repo-relative file, whether main's Security path list matches it. */
  securityMatches(files: readonly string[]): boolean[];
  /** Main's `ci/security/never-excuse.txt`, as text. */
  neverExcuseText(): string;
  /** The files this queue entry's own change touches (`HEAD^1..HEAD`). */
  changedFiles(): string[];
}

/** What the run is and where it is. */
export interface KnownOptions {
  workflow: string;
  runner: Runner;
  /** `owner/name`. */
  repo: string;
  event: string;
  /** The merge group's head ref. */
  ref: string;
  now: Date;
}

/** An empty list, with the reason. */
function empty(opts: KnownOptions, why: string, extra: Partial<KnownList> = {}): KnownList {
  return {
    schema: 1,
    workflow: opts.workflow,
    runner: opts.runner,
    computed_at: opts.now.toISOString(),
    run_id: null,
    run_url: null,
    sha: null,
    issue: null,
    red_since: null,
    expires_at: null,
    ...extra,
    entries: [],
    notes: [`no known failures are excused: ${why}`],
  };
}

const at = (o: Obj, ...keys: string[]): unknown =>
  keys.reduce<unknown>((v, k) => (isObj(v) ? v[k] : undefined), o);

/** The queue's grouping on main: why it is not ALLGREEN, or null. */
function queueGrouping(opts: KnownOptions, deps: KnownDeps): string | null {
  let doc: unknown;
  try {
    doc = deps.api(`repos/${opts.repo}/rules/branches/main?per_page=100`);
  } catch (err) {
    // Only the HTTP status is kept, so a refusal (403, 404) reads apart from a
    // network failure without putting the error text in the log.
    const status = /HTTP (\d{3})/.exec(err instanceof Error ? err.message : String(err))?.[1];
    return `main's branch rules could not be read (${status ? `HTTP ${status}` : 'no HTTP status'})`;
  }
  if (!Array.isArray(doc) || doc.length >= 100) return "main's branch rules could not be read";
  const queue = doc.filter((r) => isObj(r) && r.type === 'merge_queue');
  if (queue.length !== 1)
    return `main's branch rules hold ${queue.length} merge_queue rules, not one`;
  const grouping = at(queue[0] as Obj, 'parameters', 'grouping_strategy');
  if (grouping !== 'ALLGREEN')
    return `main's merge queue groups by ${JSON.stringify(grouping ?? null)}, not ALLGREEN`;
  return null;
}

/** M3: why this queue entry's PR gets no list, or null. */
function refusesPr(opts: KnownOptions, deps: KnownDeps): string | null {
  const pr = deps.prFromRef(opts.ref);
  if (pr === null || !/^[1-9][0-9]*$/.test(pr))
    return `the queue ref '${opts.ref}' names no pull request`;
  const doc = deps.api(`repos/${opts.repo}/pulls/${pr}`);
  if (!isObj(doc)) return `PR #${pr} could not be read`;
  const head = at(doc, 'head', 'repo', 'id');
  const base = at(doc, 'base', 'repo', 'id');
  if (typeof head !== 'number' || typeof base !== 'number' || head !== base)
    return `PR #${pr} does not come from this repository`;
  if (at(doc, 'base', 'repo', 'full_name') !== opts.repo)
    return `PR #${pr} is not a pull request into ${opts.repo}`;
  const login = at(doc, 'user', 'login');
  if (typeof login !== 'string' || login === '') return `PR #${pr} has no readable author`;
  if (login === 'dependabot[bot]') return `PR #${pr} is a Dependabot PR`;
  const changed = deps.changedFiles();
  if (changed.length === 0) return `PR #${pr}'s change lists no file`;
  const dep = changed.find((f) => DEPENDENCY_FILE.test(f));
  if (dep !== undefined) return `PR #${pr} changes a dependency file (${dep})`;
  return null;
}

/** M5: the one open alarm issue for this workflow, read by author, title, label and state only. */
function alarmIssue(
  opts: KnownOptions,
  name: string,
  deps: KnownDeps
): { number: number; created: number } | string {
  const doc = deps.api(`repos/${opts.repo}/issues?state=open&labels=${ALARM_LABEL}&per_page=100`);
  if (!Array.isArray(doc)) return 'the open main-red issues could not be read';
  const title = `main is red: ${name}`;
  const mine = doc.filter(
    (i) =>
      isObj(i) &&
      (i.pull_request === undefined || i.pull_request === null) &&
      at(i, 'user', 'login') === ALARM_AUTHOR &&
      i.title === title &&
      i.state === 'open' &&
      Array.isArray(i.labels) &&
      i.labels.some((l) => isObj(l) && l.name === ALARM_LABEL)
  ) as Obj[];
  if (mine.length === 0) return `no open '${title}' issue from the main-red alarm`;
  if (mine.length > 1) return `${mine.length} open '${title}' issues; the list reads only one`;
  const number = mine[0]!.number;
  const created = Date.parse(String(mine[0]!.created_at));
  if (typeof number !== 'number' || Number.isNaN(created))
    return 'the main-red issue has no readable number or creation time';
  return { number, created };
}

/** One push run on main, as M1 reads it. */
interface MainRun {
  id: number;
  sha: string;
  conclusion: string;
  created: number;
  /** `run_attempt`, NaN when it is not a number. */
  attempt: number;
}

/** M1: main's completed push runs of the workflow, newest first. */
function mainRuns(opts: KnownOptions, deps: KnownDeps): MainRun[] | string {
  const doc = deps.api(
    `repos/${opts.repo}/actions/workflows/${opts.workflow}/runs?branch=main&event=push&status=completed&per_page=50`
  );
  const runs = isObj(doc) ? doc.workflow_runs : undefined;
  if (!Array.isArray(runs)) return `the push runs of ${opts.workflow} could not be read`;
  const out: MainRun[] = [];
  for (const r of runs) {
    if (!isObj(r)) continue;
    const repoId = at(r, 'repository', 'id');
    if (
      r.event !== 'push' ||
      r.head_branch !== 'main' ||
      r.path !== `.github/workflows/${opts.workflow}` ||
      typeof repoId !== 'number' ||
      at(r, 'head_repository', 'id') !== repoId ||
      at(r, 'repository', 'full_name') !== opts.repo ||
      r.status !== 'completed' ||
      typeof r.id !== 'number' ||
      typeof r.head_sha !== 'string' ||
      !/^[0-9a-f]{40}$/.test(r.head_sha) ||
      typeof r.conclusion !== 'string' ||
      r.conclusion === 'cancelled' ||
      r.conclusion === 'skipped'
    )
      continue;
    const created = Date.parse(String(r.created_at));
    if (Number.isNaN(created)) continue;
    const attempt = typeof r.run_attempt === 'number' ? r.run_attempt : NaN;
    out.push({ id: r.id, sha: r.head_sha, conclusion: r.conclusion, created, attempt });
  }
  return out.sort((a, b) => b.created - a.created || b.id - a.id);
}

/** S4: the report artifacts main's run must hold, read from its latest attempt's jobs, or why not. */
function wantedReports(opts: KnownOptions, runId: number, deps: KnownDeps): string[] | string {
  const wf = KNOWN_WORKFLOWS[opts.workflow]!;
  const doc = deps.api(`repos/${opts.repo}/actions/runs/${runId}/jobs?filter=latest&per_page=100`);
  const jobs = isObj(doc) ? doc.jobs : undefined;
  if (!Array.isArray(jobs) || !isObj(doc) || doc.total_count !== jobs.length)
    return `the jobs of main's run ${runId} could not be read in one page`;
  const prefix = wf.artifacts.replace(/\*$/, '');
  const want: string[] = [];
  const shards: number[] = [];
  const totals = new Set<string>();
  for (const j of jobs) {
    const name = isObj(j) && typeof j.name === 'string' ? j.name : '';
    const m = /^(.+) \(([1-9][0-9]*)\/([1-9][0-9]*)\)$/.exec(name);
    if (m && m[1] === wf.shardJob) {
      shards.push(Number(m[2]));
      totals.add(m[3]!);
      want.push(`${prefix}${m[2]}`);
    } else if (Object.hasOwn(wf.extraJobs, name) && isObj(j) && j.conclusion !== 'skipped')
      want.push(`${prefix}${wf.extraJobs[name]}`);
  }
  if (totals.size !== 1)
    return `main's ${wf.shardJob} jobs name ${totals.size} shard counts, not one`;
  const n = Number([...totals][0]);
  const seq = Array.from({ length: n }, (_, i) => i + 1).join(' ');
  if (shards.sort((a, b) => a - b).join(' ') !== seq)
    return `main's ${wf.shardJob} jobs are not shards 1..${n} exactly`;
  return want.sort();
}

/**
 * Build the list. Never throws: every failure is an empty list with its reason.
 *
 * @param opts - The workflow, runner, repository, event, ref and clock.
 * @param deps - GitHub, main's tools and this entry's change.
 */
export function computeKnown(opts: KnownOptions, deps: KnownDeps): KnownList {
  try {
    return build(opts, deps);
  } catch (e) {
    return empty(opts, `an error stopped the list (${e instanceof Error ? e.message : String(e)})`);
  }
}

function build(opts: KnownOptions, deps: KnownDeps): KnownList {
  const wf = KNOWN_WORKFLOWS[opts.workflow];
  if (!wf || wf.runner !== opts.runner)
    return empty(opts, `${opts.workflow} with ${opts.runner} is not a workflow this list serves`);
  if (opts.event !== 'merge_group')
    return empty(opts, `a ${opts.event} run; the list serves merge-queue builds only`);
  const grouping = queueGrouping(opts, deps);
  if (grouping !== null) return empty(opts, grouping);
  const pr = refusesPr(opts, deps);
  if (pr !== null) return empty(opts, pr);
  const issue = alarmIssue(opts, wf.name, deps);
  if (typeof issue === 'string') return empty(opts, issue);
  const runs = mainRuns(opts, deps);
  if (typeof runs === 'string') return empty(opts, runs);
  const run = runs[0];
  if (!run) return empty(opts, `main has no completed push run of ${opts.workflow}`);
  const ctx = {
    run_id: run.id,
    run_url: `https://github.com/${opts.repo}/actions/runs/${run.id}`,
    sha: run.sha,
    issue: issue.number,
  };
  if (run.conclusion !== 'failure')
    return empty(opts, `main's newest push run concluded '${run.conclusion}'`, ctx);
  if (run.attempt !== 1)
    return empty(opts, `main's run ${run.id} is attempt ${run.attempt}, not its first`, ctx);
  // S2: the stretch began at main's first red run after its last green one.
  const green = runs.findIndex((r) => r.conclusion === 'success');
  if (green < 0) return empty(opts, 'no green push run is among the newest fifty', ctx);
  const since = Math.min(issue.created, runs[green - 1]!.created);
  const expires = since + KNOWN_WINDOW_HOURS * HOUR;
  if (opts.now.getTime() >= expires)
    return empty(
      opts,
      `main has been red since ${new Date(since).toISOString()}, over ${KNOWN_WINDOW_HOURS} h`,
      ctx
    );
  const window = {
    red_since: new Date(since).toISOString(),
    expires_at: new Date(expires).toISOString(),
  };
  const want = wantedReports(opts, run.id, deps);
  if (typeof want === 'string') return empty(opts, want, ctx);
  const dir = mkdtempSync(path.join(tmpdir(), 'known-failures-'));
  try {
    deps.download(run.id, wf.artifacts, dir);
    const got = readdirSync(dir).sort();
    if (got.join(' ') !== want.join(' '))
      return empty(
        opts,
        `main's run ${run.id} holds reports [${got.join(' ')}], not one per job [${want.join(' ')}]`,
        ctx
      );
    const read = readReportsIn(dir, opts.runner);
    const failed = read.tests.filter((t) => t.outcome === 'failed');
    if (read.files === 0) return empty(opts, `main's run ${run.id} left no readable report`, ctx);
    if (read.tally !== failed.length)
      return empty(
        opts,
        `main's reports count ${read.tally} failure(s) and name ${failed.length}`,
        ctx
      );
    const bad = failed.find((t) => !isRepoRelative(t.file));
    if (bad) return empty(opts, `a failing test's file is not repo-relative (${bad.file})`, ctx);
    const fine = new Set(
      read.tests.filter((t) => t.outcome !== 'failed' && t.outcome !== 'skipped').map(testId)
    );
    const byId = new Map<string, { file: string; title: string; sigs: Set<string> }>();
    for (const t of failed) {
      const id = testId(t);
      const e = byId.get(id) ?? { file: t.file, title: t.title, sigs: new Set<string>() };
      e.sigs.add(t.signature ?? '');
      byId.set(id, e);
    }
    if (byId.size > KNOWN_CAP)
      return empty(opts, `main's run failed ${byId.size} tests, over the cap of ${KNOWN_CAP}`, ctx);
    const never = parseNeverExcuse(deps.neverExcuseText());
    const ids = [...byId.keys()].sort();
    const files = ids.map((id) => repoFile(opts.runner, byId.get(id)!.file));
    const security = deps.securityMatches(files);
    if (!Array.isArray(security) || security.length !== files.length)
      return empty(opts, "main's Security path list gave no answer per file", ctx);
    const entries: KnownEntry[] = [];
    const notes: string[] = [];
    ids.forEach((id, i) => {
      const e = byId.get(id)!;
      const why =
        (fine.has(id) && 'it passed or flaked elsewhere in the run') ||
        refusesFile(files[i]!, never) ||
        (security[i] === true && 'on the Security path list') ||
        (security[i] !== false && 'the Security path list gave no answer') ||
        ((e.sigs.size !== 1 || e.sigs.has('')) && 'its failures have no single signature') ||
        null;
      if (why) notes.push(`${id} is not listed: ${why}.`);
      else
        entries.push({
          runner: opts.runner,
          file: e.file,
          title: e.title,
          signature: [...e.sigs][0]!,
        });
    });
    return {
      schema: 1,
      workflow: opts.workflow,
      runner: opts.runner,
      computed_at: opts.now.toISOString(),
      ...ctx,
      ...window,
      entries,
      notes,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
