/**
 * A GitHub event is only a hint to poll (Security's condition 9 on O12): this
 * file reads which pull request an event is about and which saved watches it
 * names. It never decides what changed; the poll and `watch-core.ts` do, with
 * the same ids as a scheduled poll, so a change seen both ways is one wake.
 *
 * Anyone may comment on or review a public pull request, so a stranger sets
 * how often hints come. A hint therefore only names watches that chose its
 * kind of change, and never makes a watch read sooner than its fastest pace.
 */
import type { ExtensionConnectionEvent } from '@dorkos/extension-api/server';
import { MIN_INTERVAL_MS, type WatchEvent, type WatchState } from './watch-core.js';

/** The changes each declared GitHub event slug can be about. */
const SLUG_EVENTS: Readonly<Record<string, readonly WatchEvent[]>> = {
  GITHUB_PULL_REQUEST_EVENT: ['merged', 'closed'],
  GITHUB_PULL_REQUEST_STATE_CHANGED_TRIGGER: ['merged', 'closed'],
  GITHUB_PULL_REQUEST_REVIEW_SUBMITTED_TRIGGER: ['review'],
  GITHUB_ISSUE_COMMENT_CREATED_TRIGGER: ['comment'],
  GITHUB_CHECK_SUITE_STATUS_CHANGED_TRIGGER: ['checks_failed', 'checks_passed'],
};

/** What an event says about the pull request it concerns. Any part but `events` may be missing. */
export interface EventHint {
  /** The changes the event can be about; a watch that chose none of them ignores it. */
  events: readonly WatchEvent[];
  owner?: string;
  repo?: string;
  number?: number;
  headSha?: string;
}

type Fields = ExtensionConnectionEvent['fields'];

/**
 * The value under the first name that matches a field, where a field matches a
 * name when it is that name or ends with `.name` (the catalog may wrap the
 * payload once, e.g. `payload.pull_request.number`). The shortest key wins.
 */
function pick(fields: Fields, names: readonly string[]): string | number | boolean | undefined {
  const keys = Object.keys(fields).sort((a, b) => a.length - b.length);
  for (const name of names) {
    const key = keys.find((k) => k === name || k.endsWith(`.${name}`));
    if (key !== undefined) return fields[key];
  }
  return undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function count(value: unknown): number | undefined {
  const n = typeof value === 'string' && /^[0-9]+$/.test(value) ? Number(value) : value;
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

/**
 * Read the repository, pull request number and head commit from an event's
 * flattened fields, tolerating the shapes GitHub's webhooks and the catalog's
 * triggers use. Returns null for an event from another service, or of a type
 * not declared.
 *
 * @param event - One event `ctx.connections.onEvent` handed over.
 */
export function readEventHint(event: ExtensionConnectionEvent): EventHint | null {
  const events = SLUG_EVENTS[event.eventType];
  if (event.service !== 'github' || !events) return null;
  const f = event.fields;
  const hint: EventHint = { events };
  const fullName = text(pick(f, ['repository.full_name', 'repo_full_name', 'full_name']));
  const split = fullName ? /^([^/\s]+)\/([^/\s]+)$/.exec(fullName) : null;
  if (split) {
    hint.owner = split[1];
    hint.repo = split[2];
  } else {
    hint.owner = text(
      pick(f, ['repository.owner.login', 'repository.owner.name', 'repo_owner', 'owner'])
    );
    hint.repo = text(pick(f, ['repository.name', 'repo_name', 'repo']));
  }
  hint.number = count(
    pick(f, [
      'pull_request.number',
      'pull_number',
      'pr_number',
      'issue.number',
      'issue_number',
      'check_suite.pull_requests.0.number',
      'pull_requests.0.number',
      'number',
    ])
  );
  hint.headSha = text(
    pick(f, ['check_suite.head_sha', 'pull_request.head.sha', 'head_sha', 'head.sha'])
  );
  return hint;
}

const same = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();

/**
 * The ids of the saved watches an event is about, among those that chose one
 * of its changes. A head commit a watch last saw names it outright; otherwise
 * the repository and number must both match.
 * A check suite on a commit no watch has seen yet (a fresh push) names every
 * watch on checks in that repository, since its head moved before a poll did.
 *
 * @param hint - What the event says.
 * @param watches - The saved watches, by registration id.
 */
export function watchesForHint(hint: EventHint, watches: Record<string, WatchState>): string[] {
  const entries = Object.entries(watches).filter(([, w]) =>
    w.events.some((e) => hint.events.includes(e))
  );
  if (hint.headSha) {
    const bySha = entries.filter(([, w]) => w.headSha !== '' && w.headSha === hint.headSha);
    if (bySha.length > 0) return bySha.map(([id]) => id);
  }
  if (!hint.owner || !hint.repo) return [];
  const inRepo = entries.filter(
    ([, w]) => same(hint.owner, w.ref.owner) && same(hint.repo, w.ref.repo)
  );
  if (hint.number !== undefined) {
    return inRepo.filter(([, w]) => w.ref.number === hint.number).map(([id]) => id);
  }
  if (!hint.headSha) return [];
  return inRepo
    .filter(([, w]) => w.events.includes('checks_failed') || w.events.includes('checks_passed'))
    .map(([id]) => id);
}

/** Events for one watch within this long of the first become one poll. */
const GATHER_MS = 5_000;

/**
 * The earliest a hint may have a watch read: its fastest pace after its last
 * read. Every poll sets `nextReadAt` to its read time plus `intervalMs`.
 *
 * @param state - The saved watch.
 */
function paceAllowsAt(state: WatchState): number {
  return state.nextReadAt - state.intervalMs + MIN_INTERVAL_MS;
}

/**
 * When a hint should poll this watch early, or null when its scheduled poll
 * comes as soon anyway.
 *
 * @param state - The saved watch.
 */
export function hintReadAt(state: WatchState): number | null {
  const at = paceAllowsAt(state);
  return at < state.nextReadAt ? at : null;
}

/**
 * Whether an early poll may read this watch now: its fastest pace has passed
 * since its last read, which a scheduled poll may have made after the hint.
 *
 * @param state - The saved watch.
 * @param now - The current time, epoch ms.
 */
export function paceAllows(state: WatchState, now: number): boolean {
  return now >= paceAllowsAt(state);
}

/** Early polls asked for by hints, gathered per watch. */
export interface HintPolls {
  /** Ask for an early poll of one watch at `at` (epoch ms) or soon after. Returns at once. */
  ask(id: string, at: number): void;
  /** Cancel every early poll not yet started. */
  stop(): void;
}

/**
 * Gather hints into early polls: a watch polls at the time asked, and never
 * sooner than {@link GATHER_MS} after the first hint, so a burst is one poll.
 * A hint while one is already waiting adds nothing. The scheduled poll keeps
 * running beside it.
 *
 * @param poll - Polls the given watches now, the same way a scheduled poll does.
 * @param now - The clock, epoch ms.
 */
export function hintPolls(poll: (ids: string[]) => Promise<void>, now = Date.now): HintPolls {
  const waiting = new Map<string, ReturnType<typeof setTimeout>>();
  return {
    ask(id, at) {
      if (waiting.has(id)) return;
      const delay = Math.max(GATHER_MS, at - now());
      const timer = setTimeout(() => {
        waiting.delete(id);
        poll([id]).catch((err) => console.error('[pr-watcher] Early poll failed:', err));
      }, delay);
      waiting.set(id, timer);
    },
    stop() {
      for (const timer of waiting.values()) clearTimeout(timer);
      waiting.clear();
    },
  };
}
