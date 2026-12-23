/**
 * A GitHub event is only a hint to poll (Security's condition 9 on O12): this
 * file reads which pull request an event is about and which saved watches it
 * names. It never decides what changed; the poll and `watch-core.ts` do, with
 * the same ids as a scheduled poll, so a change seen both ways is one wake.
 */
import type { ExtensionConnectionEvent } from '@dorkos/extension-api/server';
import type { WatchState } from './watch-core.js';

/** What an event says about the pull request it concerns. Any part may be missing. */
export interface EventHint {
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
 * triggers use. Returns null for an event from another service.
 *
 * @param event - One event `ctx.connections.onEvent` handed over.
 */
export function readEventHint(event: ExtensionConnectionEvent): EventHint | null {
  if (event.service !== 'github') return null;
  const f = event.fields;
  const hint: EventHint = {};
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
 * The ids of the saved watches an event is about. A head commit a watch last
 * saw names it outright; otherwise the repository and number must both match.
 * A check suite on a commit no watch has seen yet (a fresh push) names every
 * watch on checks in that repository, since its head moved before a poll did.
 *
 * @param hint - What the event says.
 * @param watches - The saved watches, by registration id.
 */
export function watchesForHint(hint: EventHint, watches: Record<string, WatchState>): string[] {
  const entries = Object.entries(watches);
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

/** Hints poll one watch at most once in this long; a hint inside it waits for its end. */
const HINT_GAP_MS = 30_000;

/** Early polls asked for by hints, gathered and spaced per watch. */
export interface HintPolls {
  /** Ask for an early poll of these watches. Returns at once. */
  ask(ids: readonly string[]): void;
  /** Cancel every early poll not yet started. */
  stop(): void;
}

/**
 * Gather hints into early polls: the first hint for a watch polls it
 * {@link GATHER_MS} later, so a burst is one poll, and never sooner than
 * {@link HINT_GAP_MS} after the last early poll of it. A hint while one is
 * already waiting adds nothing. The scheduled poll keeps running beside it.
 *
 * @param poll - Polls the given watches now, the same way a scheduled poll does.
 * @param now - The clock, epoch ms.
 */
export function hintPolls(poll: (ids: string[]) => Promise<void>, now = Date.now): HintPolls {
  const waiting = new Map<string, ReturnType<typeof setTimeout>>();
  const lastPolled = new Map<string, number>();
  return {
    ask(ids) {
      for (const id of ids) {
        if (waiting.has(id)) continue;
        const at = Math.max(now() + GATHER_MS, (lastPolled.get(id) ?? -Infinity) + HINT_GAP_MS);
        const timer = setTimeout(() => {
          waiting.delete(id);
          lastPolled.set(id, now());
          poll([id]).catch((err) => console.error('[pr-watcher] Early poll failed:', err));
        }, at - now());
        waiting.set(id, timer);
      }
    },
    stop() {
      for (const timer of waiting.values()) clearTimeout(timer);
      waiting.clear();
    },
  };
}
