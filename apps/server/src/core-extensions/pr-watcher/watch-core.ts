/**
 * The pull request watch, with no reader and no clock of its own: what to read
 * on each poll, which changes are new, the words and ids for each, and how fast
 * to poll next (spec `one-wake-and-watchers` §11.3, §11.4).
 *
 * This file imports nothing, so the DorkOS PR Watcher mini app can carry an
 * exact copy of it (`apps/server/src/core-extensions/pr-watcher/watch-core.ts`):
 * a mini app may not import a package. `pnpm --filter @dorkos/pr-watch sync`
 * writes that copy, and a test fails when the two differ.
 *
 * @module watch-core
 */

/** A change a watch can report. */
export type WatchEvent =
  'merged' | 'closed' | 'checks_failed' | 'checks_passed' | 'review' | 'comment';

/** Every event, in the order they are documented. */
const ALL_EVENTS: readonly WatchEvent[] = [
  'merged',
  'closed',
  'checks_failed',
  'checks_passed',
  'review',
  'comment',
];

/** The events watched when none are named. */
const DEFAULT_EVENTS: readonly WatchEvent[] = ['merged', 'closed', 'checks_failed', 'review'];

/** The most reads one watch may spend before it stops. */
const READ_CAP = 2000;

/**
 * The first poll interval, and the one any change resets to: the fastest a
 * watch ever reads.
 */
const MIN_INTERVAL_MS = 2 * 60_000;

/**
 * When a watch reads next. `scheduled` is when its own pace reads it.
 * `earliest` is the soonest anything may make it read: its fastest pace after
 * its last read, so an early read (an event's hint) never reads faster.
 *
 * @param state - The saved watch.
 */
export function readTimes(state: WatchState): { earliest: number; scheduled: number } {
  return {
    earliest: state.nextReadAt - state.intervalMs + MIN_INTERVAL_MS,
    scheduled: state.nextReadAt,
  };
}

/** The slowest a quiet watch polls. */
const MAX_INTERVAL_MS = 30 * 60_000;

/** At most this many wakes for one poll's reviews and comments. */
const TEXT_PER_POLL = 2;

/**
 * At most this many review and comment wakes an hour. DorkOS allows a watch 30
 * fires an hour, so the rest is always there for checks and the merge.
 */
const TEXT_FIRES_PER_HOUR = 20;

const HOUR_MS = 3_600_000;

/** Reviews a reader returns per page, oldest first (GitHub's largest page). */
export const REVIEWS_PER_PAGE = 100;

/** At most this many pages of reviews already there are walked when a watch starts. */
const START_REVIEW_PAGES = 10;

/** How many fired event ids a watch remembers. */
const FIRED_MEMORY = 100;

/** How much of a review or comment body goes into the words. */
const BODY_LIMIT = 2000;

/** The longest a login or check name may be in the words. */
const NAME_LIMIT = 100;

/** How many failed check names the words list. */
const FAILED_NAMES_LIMIT = 10;

/** A pull request: `owner/repo#number`. */
export interface PrRef {
  owner: string;
  repo: string;
  number: number;
}

/** What a read of the pull request returns. */
export interface PullRequestSnapshot {
  state: 'open' | 'closed';
  merged: boolean;
  mergedBy: string | null;
  headSha: string;
}

/** One check run on a commit. `conclusion` is null until it completes. */
export interface CheckRunSnapshot {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
}

/** One review on the pull request. */
export interface ReviewSnapshot {
  id: number;
  author: string;
  state: string;
  body: string;
}

/** One comment on the pull request's conversation. */
export interface CommentSnapshot {
  id: number;
  author: string;
  body: string;
  createdAt: string;
}

/**
 * Where the reads come from: GitHub's REST API for the command-line tool, the
 * person's GitHub connection inside DorkOS. Each method is one read.
 */
export interface GitHubReader {
  pullRequest(ref: PrRef): Promise<PullRequestSnapshot>;
  checkRuns(ref: PrRef, sha: string): Promise<CheckRunSnapshot[]>;
  /** One page of reviews, oldest first, {@link REVIEWS_PER_PAGE} to a page; `page` starts at 1. */
  reviews(ref: PrRef, page: number): Promise<ReviewSnapshot[]>;
  /** Comments created or updated at or after `since` (ISO 8601). */
  comments(ref: PrRef, since: string): Promise<CommentSnapshot[]>;
}

/** Why a read failed. `spend_refused` ends the watch; the others slow it down. */
export type ReadFailure = 'rate_limited' | 'spend_refused' | 'failed';

/** A reader throws this when a read does not answer. */
export class WatchReadError extends Error {
  /** Why the read failed. */
  readonly reason: ReadFailure;

  /**
   * A read that did not answer.
   *
   * @param reason - Why the read failed.
   * @param message - What went wrong, in plain words.
   */
  constructor(reason: ReadFailure, message: string) {
    super(message);
    this.name = 'WatchReadError';
    this.reason = reason;
  }
}

/** Everything a watch remembers between polls. Plain data, safe to save as JSON. */
export interface WatchState {
  ref: PrRef;
  events: WatchEvent[];
  /** The deadline, epoch ms. */
  notAfter: number;
  reads: number;
  nextReadAt: number;
  intervalMs: number;
  headSha: string;
  /** The newest review id already seen. */
  lastReviewId: number;
  /** The newest comment id already seen. */
  lastCommentId: number;
  /** Comments are read from this time on (ISO 8601). */
  commentsSince: string;
  /** Event ids already fired, newest last. */
  fired: string[];
  /** When review and comment wakes went out in the last hour, epoch ms. */
  textFiredAt?: number[];
  /** The page of reviews the next poll reads; 1 when absent. */
  reviewPage?: number;
}

/** One change to report. `final` means nothing more can happen: the watch ends with it. */
export interface WatchFire {
  eventId: string;
  text: string;
  final: boolean;
}

/** What one poll found. */
export interface PollResult {
  fires: WatchFire[];
  /** The state to save once every fire has been delivered. */
  state: WatchState;
  /** Set when the watch is over: no more polls. */
  ended: 'final' | 'deadline' | null;
}

/** A watch's starting point, before its first poll. */
export interface StartResult {
  state: WatchState | null;
  /** Set when the pull request is already merged or closed: nothing to watch. */
  alreadyDone: 'merged' | 'closed' | null;
}

/**
 * Read `owner/repo#123` or a GitHub pull request URL. Returns null when it is
 * neither.
 *
 * @param input - What the person or agent wrote.
 */
export function parsePrRef(input: string): PrRef | null {
  const text = input.trim();
  const short = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#([0-9]+)$/.exec(text);
  const url =
    /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/([0-9]+)(?:[/?#].*)?$/.exec(
      text
    );
  const match = short ?? url;
  if (!match) return null;
  // GitHub allows no owner or repository made only of dots (`..` would climb a path).
  if (/^\.+$/.test(match[1]) || /^\.+$/.test(match[2])) return null;
  const number = Number(match[3]);
  if (!Number.isSafeInteger(number) || number < 1) return null;
  return { owner: match[1], repo: match[2], number };
}

/**
 * `acme/site#123`.
 *
 * @param ref - The pull request.
 */
export function formatPrRef(ref: PrRef): string {
  return `${ref.owner}/${ref.repo}#${ref.number}`;
}

/**
 * `PR #123 in acme/site`: how a person reads the pull request's name.
 *
 * @param ref - The pull request.
 */
export function prLabel(ref: PrRef): string {
  return `PR #${ref.number} in ${ref.owner}/${ref.repo}`;
}

/**
 * Read a list of event names, keeping only known ones, in documented order.
 * Returns null when an unknown name is in it.
 *
 * @param names - Event names, or undefined for the default set.
 */
export function parseEvents(names: readonly string[] | undefined): WatchEvent[] | null {
  if (names === undefined || names.length === 0) return [...DEFAULT_EVENTS];
  const known = new Set<string>(ALL_EVENTS);
  if (names.some((n) => !known.has(n))) return null;
  return ALL_EVENTS.filter((e) => names.includes(e));
}

/**
 * Read the pull request once and record what is already there, so only later
 * changes are reported. Every read counts against the cap.
 *
 * @param reader - Where reads come from.
 * @param ref - The pull request.
 * @param events - What to watch.
 * @param notAfter - The deadline, epoch ms.
 * @param now - The current time, epoch ms.
 */
export async function startWatch(
  reader: GitHubReader,
  ref: PrRef,
  events: WatchEvent[],
  notAfter: number,
  now: number
): Promise<StartResult> {
  const pr = await reader.pullRequest(ref);
  if (pr.merged) return { state: null, alreadyDone: 'merged' };
  if (pr.state === 'closed') return { state: null, alreadyDone: 'closed' };
  let reads = 1;
  const fired: string[] = [];
  if (watchesChecks(events)) {
    const runs = await reader.checkRuns(ref, pr.headSha);
    reads += 1;
    const current = checksEvent(pr.headSha, runs);
    if (current) fired.push(current.eventId);
  }
  let lastReviewId = 0;
  let reviewPage = 1;
  if (events.includes('review')) {
    // Walk to the last page of reviews already there, so only later ones are news.
    for (let page = 1; page <= START_REVIEW_PAGES; page++) {
      const reviews = await reader.reviews(ref, page);
      reads += 1;
      reviewPage = page;
      lastReviewId = Math.max(lastReviewId, ...byId(reviews).map((r) => r.id));
      if (reviews.length < REVIEWS_PER_PAGE) break;
    }
  }
  const commentsSince = new Date(now).toISOString();
  return {
    alreadyDone: null,
    state: {
      ref,
      events,
      notAfter,
      reads,
      nextReadAt: now + MIN_INTERVAL_MS,
      intervalMs: MIN_INTERVAL_MS,
      headSha: pr.headSha,
      lastReviewId,
      reviewPage,
      lastCommentId: 0,
      commentsSince,
      fired,
    },
  };
}

/**
 * How many reads the next poll may spend: the pull request, then its checks,
 * reviews and comments when the chosen events need them.
 *
 * @param events - What is watched.
 */
function readsPerPoll(events: readonly WatchEvent[]): number {
  return (
    1 +
    (watchesChecks(events) ? 1 : 0) +
    (events.includes('review') ? 1 : 0) +
    (events.includes('comment') ? 1 : 0)
  );
}

/**
 * Poll one watch: read what its events need, and return each new change in
 * order with the state to save after they are delivered. A change seen again
 * gets the same event id, so delivering it twice is one wake.
 *
 * @param reader - Where reads come from.
 * @param state - The saved state.
 * @param now - The current time, epoch ms.
 * @param watcherName - Who stops watching, in the words of a last message.
 */
export async function pollWatch(
  reader: GitHubReader,
  state: WatchState,
  now: number,
  watcherName = 'PR Watcher'
): Promise<PollResult> {
  if (now >= state.notAfter) return { fires: [], state, ended: 'deadline' };
  if (state.reads + readsPerPoll(state.events) > READ_CAP) {
    return stopped(state, watcherName, 'read_limit');
  }
  const next: WatchState = { ...state, fired: [...state.fired] };
  const fires: WatchFire[] = [];
  try {
    const pr = await reader.pullRequest(state.ref);
    next.reads += 1;
    next.headSha = pr.headSha;
    if (watchesChecks(state.events)) {
      const runs = await reader.checkRuns(state.ref, pr.headSha);
      next.reads += 1;
      const change = checksEvent(pr.headSha, runs);
      if (change && state.events.includes(change.kind)) fires.push(change);
    }
    // Anyone may review or comment on a public pull request, so these are counted and
    // folded (below) to leave room for the changes that matter under any wake limit.
    const text: TextFire[] = [];
    const seen = {
      review: state.lastReviewId,
      comment: state.lastCommentId,
      since: state.commentsSince,
    };
    let reviewPage: { page: number; count: number; newest: number } | null = null;
    if (state.events.includes('review')) {
      const page = state.reviewPage ?? 1;
      const reviews = await reader.reviews(state.ref, page);
      next.reads += 1;
      const usable = byId(reviews);
      reviewPage = { page, count: reviews.length, newest: Math.max(0, ...usable.map((r) => r.id)) };
      for (const review of usable) {
        if (review.id <= state.lastReviewId) continue;
        text.push({
          eventId: `review:${review.id}`,
          text: reviewText(review),
          final: false,
          decisive: DECISIVE.has(review.state),
        });
        seen.review = review.id;
      }
    }
    if (state.events.includes('comment')) {
      const comments = await reader.comments(state.ref, state.commentsSince);
      next.reads += 1;
      for (const comment of byId(comments)) {
        if (comment.id <= state.lastCommentId) continue;
        text.push({
          eventId: `comment:${comment.id}`,
          text: commentText(comment),
          final: false,
          decisive: false,
        });
        seen.comment = comment.id;
        if (comment.createdAt > seen.since) seen.since = comment.createdAt;
      }
    }
    if (pr.merged || pr.state === 'closed') {
      // Nothing can be delivered after the last change, so it goes out alone and first.
      fires.length = 0;
      fires.push(endEvent(state.ref, pr));
    } else {
      const recent = (state.textFiredAt ?? []).filter((t) => t > now - HOUR_MS);
      next.textFiredAt = recent;
      const room = TEXT_FIRES_PER_HOUR - recent.length;
      if (text.length > 0 && room > 0) {
        const folded = foldText(text, Math.min(room, TEXT_PER_POLL));
        fires.push(...folded);
        next.textFiredAt = [...recent, ...folded.map(() => now)];
        next.lastReviewId = seen.review;
        next.lastCommentId = seen.comment;
        next.commentsSince = seen.since;
      }
      // Past the hour's share, reviews and comments wait (unread marks stay put) and are
      // folded into the next poll that has room.
    }
    // GitHub lists reviews oldest first, a page at a time: once a page is full and all
    // of it is seen, the next poll reads the page after it.
    if (
      reviewPage &&
      reviewPage.count >= REVIEWS_PER_PAGE &&
      reviewPage.newest <= next.lastReviewId
    ) {
      next.reviewPage = reviewPage.page + 1;
    }
  } catch (err) {
    if (err instanceof WatchReadError && err.reason === 'spend_refused') {
      return stopped(state, watcherName, 'spend');
    }
    // A rate limit or a failed read: try again later, more slowly.
    next.intervalMs = Math.min(state.intervalMs * 2, MAX_INTERVAL_MS);
    next.nextReadAt = now + next.intervalMs;
    return { fires: [], state: next, ended: null };
  }
  const fresh = fires.filter((f) => !state.fired.includes(f.eventId));
  for (const f of fresh) next.fired.push(f.eventId);
  next.fired = next.fired.slice(-FIRED_MEMORY);
  next.intervalMs =
    fresh.length > 0 ? MIN_INTERVAL_MS : Math.min(state.intervalMs * 2, MAX_INTERVAL_MS);
  next.nextReadAt = now + next.intervalMs;
  const ended = fires.some((f) => f.final) ? 'final' : null;
  // The terminal change always goes out, even if it was fired before, so the watch can end.
  const out = fires.filter((f) => f.final || fresh.includes(f));
  return { fires: out, state: next, ended };
}

/** Items with a usable id, oldest first. A malformed answer's item is skipped. */
function byId<T extends { id: number }>(items: readonly T[]): T[] {
  return items.filter((i) => Number.isSafeInteger(i.id)).sort((a, b) => a.id - b.id);
}

/** Review states that decide something, shown first when a poll's reviews are folded. */
const DECISIVE = new Set(['APPROVED', 'CHANGES_REQUESTED']);

/** A review or comment wake, and whether it decides something. */
type TextFire = WatchFire & { decisive: boolean };

/**
 * At most `max` wakes (1 or 2) for one poll's reviews and comments. With room
 * for two: the newest approval or change request in full (else the newest
 * item), then one that counts the others. With room for one: a single count. A
 * count's id names the last item it covers, so the same backlog folds to the
 * same id.
 */
function foldText(text: TextFire[], max: number): WatchFire[] {
  const plain = (f: TextFire): WatchFire => ({ eventId: f.eventId, text: f.text, final: false });
  if (text.length <= max) return text.map(plain);
  const last = text[text.length - 1].eventId;
  if (max < 2) {
    return [
      { eventId: `more:${last}`, text: `${text.length} new reviews and comments.`, final: false },
    ];
  }
  const headline = [...text].reverse().find((f) => f.decisive) ?? text[text.length - 1];
  const more: WatchFire = {
    eventId: `more:${last}`,
    text: `${text.length - 1} other reviews and comments came in too.`,
    final: false,
  };
  return [plain(headline), more];
}

/** True when a check event is chosen, so check runs must be read. */
function watchesChecks(events: readonly WatchEvent[]): boolean {
  return events.includes('checks_failed') || events.includes('checks_passed');
}

/** Conclusions that count as a failure. */
const FAILED = new Set(['failure', 'timed_out', 'action_required', 'startup_failure']);

/** Conclusions that count as passing. */
const PASSED = new Set(['success', 'neutral', 'skipped']);

/**
 * The checks' current outcome on `sha`, or null while it is not settled. A
 * failure counts as soon as one check fails; a pass only once every check
 * completed and passed. A re-run makes new check runs with new ids, so a new
 * outcome on the same commit gets a new id.
 */
function checksEvent(
  sha: string,
  allRuns: readonly CheckRunSnapshot[]
): (WatchFire & { kind: WatchEvent }) | null {
  const runs = byId(allRuns);
  if (runs.length === 0) return null;
  const short = sha.slice(0, 7);
  const failed = runs.filter((r) => r.conclusion !== null && FAILED.has(r.conclusion));
  if (failed.length > 0) {
    const newest = Math.max(...failed.map((r) => r.id));
    const names = failed
      .map((r) => oneLine(r.name, NAME_LIMIT))
      .slice(0, FAILED_NAMES_LIMIT)
      .join(', ');
    return {
      kind: 'checks_failed',
      eventId: `checks-failed:${sha}:${newest}`,
      text: `Checks failed on ${short}: ${names}.`,
      final: false,
    };
  }
  const settled = runs.every(
    (r) => r.status === 'completed' && r.conclusion !== null && PASSED.has(r.conclusion)
  );
  if (!settled) return null;
  return {
    kind: 'checks_passed',
    eventId: `checks-passed:${sha}:${Math.max(...runs.map((r) => r.id))}`,
    text: `All checks passed on ${short}.`,
    final: false,
  };
}

/** The last change: merged or closed. */
function endEvent(ref: PrRef, pr: PullRequestSnapshot): WatchFire {
  if (pr.merged) {
    const by = pr.mergedBy ? ` by ${oneLine(pr.mergedBy, NAME_LIMIT)}` : '';
    return { eventId: 'merged', text: `${prLabel(ref)} was merged${by}.`, final: true };
  }
  return { eventId: 'closed', text: `${prLabel(ref)} was closed without merging.`, final: true };
}

/** How a review's state reads. */
function reviewWord(state: string): string {
  if (state === 'APPROVED') return 'approved';
  if (state === 'CHANGES_REQUESTED') return 'changes requested';
  return 'commented';
}

/** The words for one review. */
function reviewText(review: ReviewSnapshot): string {
  const body = review.body.trim().slice(0, BODY_LIMIT);
  const head = `${oneLine(review.author, NAME_LIMIT)} left a review: ${reviewWord(review.state)}.`;
  return body ? `${head} ${body}` : head;
}

/** The words for one comment. */
function commentText(comment: CommentSnapshot): string {
  const author = oneLine(comment.author, NAME_LIMIT);
  return `${author} commented: ${comment.body.trim().slice(0, BODY_LIMIT)}.`;
}

/**
 * A name from GitHub (a login or a check's name) as one short line: no
 * control characters or line breaks, so it cannot pass for words of its own.
 */
function oneLine(text: string, limit: number): string {
  // eslint-disable-next-line no-control-regex -- removing control characters is the point.
  const controls = /[\u0000-\u001f\u007f]+/g;
  return text.replace(controls, ' ').trim().slice(0, limit);
}

/** The last message of a watch that stopped on a limit. */
function stopped(state: WatchState, watcherName: string, why: 'read_limit' | 'spend'): PollResult {
  const reason =
    why === 'read_limit' ? 'it reached its read limit' : 'a spending limit refused its reads';
  return {
    fires: [
      {
        eventId: `stopped:${why}`,
        text: `${watcherName} stopped watching ${prLabel(state.ref)}: ${reason}.`,
        final: true,
      },
    ],
    state,
    ended: 'final',
  };
}
