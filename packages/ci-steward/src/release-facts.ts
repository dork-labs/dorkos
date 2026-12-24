/**
 * The two snapshot facts `tracked.merged-to-released` joins (release-lead.ts):
 * the day's merge commits and what each of the day's releases shipped, and the
 * Desktop Release runs `tracked.desktop-release-wall-clock` reads. Kept out of
 * data.ts, which holds every other snapshot schema, by its line limit.
 */
import { z } from 'zod';

/**
 * One merged PR's merge commit on the default branch, so a release that ships
 * the commit can be timed back to the merge (`tracked.merged-to-released`).
 */
export const MergeSchema = z
  .object({
    pr: z.number(),
    /** The merge commit, short (12). */
    sha: z.string(),
    /** The PR's `mergedAt`, not the commit's date: a queue build's commit is made 20 to 60 minutes before the merge. */
    at: z.string(),
  })
  .strict();
/** One merged PR's merge commit. */
export type Merge = z.infer<typeof MergeSchema>;

/**
 * One published release and the default-branch commits in its range: the
 * commits reachable from its tag and not from the release published before it,
 * plus the source of each `git cherry-pick -x` among them
 * (`tracked.merged-to-released`, `releaseContents` in release-lead.ts). The
 * release commit itself is left out: it is the release, not a change waiting
 * for one.
 */
export const ReleaseContentsSchema = z
  .object({
    tag: z.string(),
    published_at: z.string(),
    /** The release the range starts from; null when none was published before it, and then `shas` is empty. */
    base: z.string().nullable(),
    /** Short (12) SHAs. */
    shas: z.array(z.string()),
  })
  .strict();
/** One published release and the commits it shipped. */
export type ReleaseContents = z.infer<typeof ReleaseContentsSchema>;

/**
 * One run of the Desktop Release workflow, with the GitHub Release its ref
 * names (`tracked.desktop-release-wall-clock`).
 *
 * Every run of the workflow is kept, whatever its event, and the metric's
 * population rules (tag pushes only, the earliest run per tag, nothing slower
 * than 24 hours) are applied by the reader, `desktopReleaseWallClock` in
 * verdicts.ts. Keeping the raw runs is what lets the earliest-run rule look
 * across a day boundary, and lets a rule change without re-collecting.
 */
export const DesktopReleaseRunSchema = z
  .object({
    /** The run's head branch: the tag, for a tag push. */
    ref: z.string(),
    /** `push` for a tag push; `workflow_dispatch` runs are kept and never counted. */
    event: z.string(),
    /** The run's `created_at`. */
    started: z.string(),
    /** The ref's published GitHub Release when the day was collected; null when none was (draft, missing, or not yet). */
    published_at: z.string().nullable(),
  })
  .strict();
/** One run of the Desktop Release workflow. */
export type DesktopReleaseRun = z.infer<typeof DesktopReleaseRunSchema>;
