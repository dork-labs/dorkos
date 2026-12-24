/**
 * Hand re-runs of PR `test.yml` runs: attempts a person (or an agent on the
 * shared login) started, as opposed to the pipeline's own re-runs. flake-rerun
 * re-runs with the job's GITHUB_TOKEN, so its attempts are triggered by
 * `github-actions[bot]`; queue-reentry uses the merge-tail App. Anything else
 * with `run_attempt > 1` was started by hand. A measurement only: nothing
 * gates on it (ledger 261224-120000).
 *
 * The runs list carries only the latest attempt's `triggering_actor`, so a run
 * whose latest attempt was the pipeline's hides any earlier hand attempt, and a
 * run re-run after its creation day was collected is not seen. Both undercount,
 * never overcount.
 */
import { z } from 'zod';
import { BudgetExhausted, type Gh } from './gh.ts';
import type { Run } from './series.ts';

/**
 * A PR `test.yml` run whose latest attempt someone started by hand: attempt
 * above 1, started by neither `github-actions[bot]` (flake-rerun) nor the
 * merge-tail App (queue-reentry). `Snapshot.hand_reruns` in data.ts.
 */
export const HandRerunSchema = z
  .object({
    /** The PR, from the run's links or the head commit's PRs; null when neither said. */
    pr: z.number().nullable(),
    /** The run's head branch, kept so a null `pr` can still be traced. */
    branch: z.string().nullable(),
    run_id: z.number(),
    attempt: z.number(),
    /** `triggering_actor.login` of the latest attempt. */
    actor: z.string(),
    /** UTC day the latest attempt started (`run_started_at`, else the snapshot's day). */
    day: z.string(),
  })
  .strict();
/** One hand re-run of a PR test run. */
export type HandRerun = z.infer<typeof HandRerunSchema>;

/** The workflow whose PR runs are watched. */
export const HAND_RERUN_WORKFLOW = 'test.yml';

/**
 * Logins whose re-runs are the pipeline's own: flake-rerun (job GITHUB_TOKEN)
 * and queue-reentry (the merge-tail App, `dorkos-merge-tail`).
 */
export const PIPELINE_ACTORS: ReadonlySet<string> = new Set([
  'github-actions[bot]',
  'dorkos-merge-tail[bot]',
]);

/** A branch name the snapshot may carry; anything else (a fork's name included) is dropped. */
const BRANCH_SHAPE = /^[A-Za-z0-9._/-]{1,100}$/;

/** The head branch if it has a plain shape, else null: a fork PR's author picks this text. */
export function safeBranch(branch: string | null | undefined): string | null {
  return typeof branch === 'string' && BRANCH_SHAPE.test(branch) ? branch : null;
}

/**
 * The day's hand re-runs, oldest first, with `pr` from the run's own links
 * (null when GitHub no longer links one; `fillHandRerunPrs` looks those up).
 *
 * @param runs - The day's runs.
 * @param day - The snapshot's UTC day, for a run with no `run_started_at`.
 */
export function handReruns(runs: readonly Run[], day: string): HandRerun[] {
  return runs
    .filter(
      (r) =>
        r.event === 'pull_request' &&
        r.path.slice(r.path.lastIndexOf('/') + 1) === HAND_RERUN_WORKFLOW &&
        r.run_attempt > 1 &&
        // Unknown actor (an older recording) is not counted: only a known human is.
        typeof r.triggering_actor === 'string' &&
        !PIPELINE_ACTORS.has(r.triggering_actor)
    )
    .map((r) => ({
      pr: r.pull_requests?.[0] ?? null,
      branch: safeBranch(r.head_branch),
      run_id: r.id,
      attempt: r.run_attempt,
      actor: r.triggering_actor!,
      day: /^\d{4}-\d{2}-\d{2}T/.test(r.run_started_at ?? '')
        ? r.run_started_at!.slice(0, 10)
        : day,
    }))
    .sort((a, b) => a.run_id - b.run_id);
}

/**
 * Fill in `pr` for hand re-runs GitHub no longer links to one (a merged PR's
 * runs lose their `pull_requests`), with one `commits/{sha}/pulls` read per
 * head SHA. The PR whose head branch matches wins, else a lone PR. A failed
 * read, or a spent budget, leaves `pr` null: the branch still names it.
 *
 * @param gh - The client.
 * @param repo - `owner/name`.
 * @param items - The day's hand re-runs, filled in place.
 * @param runs - The day's runs, for each item's head SHA.
 * @returns `items`, for chaining.
 */
export function fillHandRerunPrs(
  gh: Gh,
  repo: string,
  items: HandRerun[],
  runs: readonly Run[]
): HandRerun[] {
  const shaOf = new Map(runs.map((r) => [r.id, r.head_sha]));
  const bySha = new Map<string, number | null>();
  for (const item of items) {
    if (item.pr !== null) continue;
    const sha = shaOf.get(item.run_id);
    if (!sha) continue;
    if (!bySha.has(sha)) {
      try {
        const res = gh.rest(`repos/${repo}/commits/${sha}/pulls?per_page=10`);
        const prs = (Array.isArray(res) ? res : []) as {
          number?: unknown;
          head?: { ref?: unknown };
        }[];
        // A commit shared by several PRs is credited only to the one whose
        // branch matches; with no match, only a lone PR is unambiguous.
        const hit =
          prs.find((p) => item.branch !== null && p.head?.ref === item.branch) ??
          (prs.length === 1 ? prs[0] : undefined);
        bySha.set(sha, Number.isInteger(hit?.number) ? Number(hit!.number) : null);
      } catch (e) {
        if (e instanceof BudgetExhausted) return items;
        bySha.set(sha, null);
      }
    }
    item.pr = bySha.get(sha) ?? null;
  }
  return items;
}
