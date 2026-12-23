/**
 * Which watch a GitHub event names, across the payload shapes GitHub's webhooks
 * and the catalog's triggers use, which watches a slug's kind of change
 * concerns, the pace a hint may poll at, and how hints gather into early polls.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExtensionConnectionEvent } from '@dorkos/extension-api/server';
import {
  hintPolls,
  hintReadAt,
  paceAllows,
  readEventHint,
  watchesForHint,
} from '../../../core-extensions/pr-watcher/event-hint.js';
import type { WatchState } from '../../../core-extensions/pr-watcher/watch-core.js';

const PR = 'GITHUB_PULL_REQUEST_EVENT';
const CHECKS = 'GITHUB_CHECK_SUITE_STATUS_CHANGED_TRIGGER';
const COMMENT = 'GITHUB_ISSUE_COMMENT_CREATED_TRIGGER';

function event(
  fields: ExtensionConnectionEvent['fields'],
  eventType = PR,
  service = 'github'
): ExtensionConnectionEvent {
  return {
    eventId: 'evt-1',
    service,
    eventType,
    title: 'A GitHub event',
    text: '',
    fields,
    receivedAt: '2026-01-05T10:00:00Z',
  };
}

function watch(owner: string, repo: string, number: number, headSha: string): WatchState {
  return {
    ref: { owner, repo, number },
    events: ['merged', 'closed', 'checks_failed', 'review'],
    notAfter: 0,
    reads: 0,
    nextReadAt: 0,
    intervalMs: 0,
    headSha,
    lastReviewId: 0,
    lastCommentId: 0,
    commentsSince: '',
    fired: [],
  };
}

const watches = {
  'wake-1': watch('acme', 'site', 123, 'aaaaaaa1'),
  'wake-2': watch('acme', 'site', 124, 'bbbbbbb2'),
  'wake-3': watch('acme', 'docs', 123, 'ccccccc3'),
};

const ids = (fields: ExtensionConnectionEvent['fields'], eventType = PR) =>
  watchesForHint(readEventHint(event(fields, eventType))!, watches);

describe('readEventHint and watchesForHint', () => {
  // Purpose: each payload shape names the one watched pull request it is about.
  it.each([
    ['a webhook pull request', { 'repository.full_name': 'acme/site', 'pull_request.number': 123 }],
    ['a trigger with owner, repo and number', { owner: 'Acme', repo: 'Site', number: 123 }],
    ['a wrapped payload', { 'payload.repository.full_name': 'acme/site', 'payload.number': 123 }],
    ['an issue comment', { 'repository.full_name': 'acme/site', 'issue.number': '123' }],
    ['a trigger with pull_number', { repo_owner: 'acme', repo_name: 'site', pull_number: 123 }],
  ])('finds the watch from %s', (_shape, fields) => {
    expect(ids(fields)).toEqual(['wake-1']);
  });

  // Purpose: a check suite on the head a watch last saw names that watch, whatever the repo field.
  it('finds the watch from a check suite on a seen head', () => {
    expect(ids({ 'check_suite.head_sha': 'aaaaaaa1' }, CHECKS)).toEqual(['wake-1']);
  });

  // Purpose: Security's pace condition (b). A comment hint names no watch that did not
  // choose comments, so a stranger's comments cost it nothing.
  it('names no watch for a kind of change it did not choose', () => {
    const fields = { 'repository.full_name': 'acme/site', 'issue.number': 123 };
    expect(ids(fields, COMMENT)).toEqual([]);
    const withComments = { 'wake-1': { ...watches['wake-1'], events: ['comment' as const] } };
    expect(watchesForHint(readEventHint(event(fields, COMMENT))!, withComments)).toEqual([
      'wake-1',
    ]);
  });

  // Purpose: condition 11. Another repo, another number, or no repo at all names nothing.
  it.each([
    ['another repo', { 'repository.full_name': 'acme/other', 'pull_request.number': 123 }],
    ['another number', { 'repository.full_name': 'acme/site', 'pull_request.number': 9 }],
    ['a number with no repo', { 'pull_request.number': 123 }],
    ['a repo with no number', { 'repository.full_name': 'acme/site' }],
  ])('names no watch for %s', (_shape, fields) => {
    expect(ids(fields)).toEqual([]);
  });

  // Purpose: a check suite on a fresh push names the repo's watches on checks, since
  // their saved head is older than the push.
  it('names the repo watches on checks for a check suite on an unseen head', () => {
    expect(
      ids({ 'repository.full_name': 'acme/site', 'check_suite.head_sha': 'ddddddd4' }, CHECKS)
    ).toEqual(['wake-1', 'wake-2']);
  });

  // Purpose: an event from another service, or of a type not declared, is not a hint.
  it('reads nothing from another service or an undeclared type', () => {
    const fields = { owner: 'acme', repo: 'site', number: 123 };
    expect(readEventHint(event(fields, PR, 'linear'))).toBeNull();
    expect(readEventHint(event(fields, 'GITHUB_STAR_ADDED_TRIGGER'))).toBeNull();
  });
});

describe('hint pace', () => {
  const MIN = 2 * 60_000;
  const lastRead = 1_000_000;
  const at = (intervalMs: number) => ({
    ...watches['wake-1'],
    intervalMs,
    nextReadAt: lastRead + intervalMs,
  });

  // Purpose: Security's pace condition (a). A hint reads no sooner than two minutes after
  // the last read, and not at all when the scheduled poll comes as soon.
  it('allows an early read only at the fastest pace, and only when it is earlier', () => {
    expect(hintReadAt(at(8 * 60_000))).toBe(lastRead + MIN);
    expect(hintReadAt(at(MIN))).toBeNull();
    expect(paceAllows(at(8 * 60_000), lastRead + MIN - 1)).toBe(false);
    expect(paceAllows(at(8 * 60_000), lastRead + MIN)).toBe(true);
  });
});

describe('hintPolls', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // Purpose: a burst is one poll at the time asked, never sooner than five seconds on.
  it('gathers a burst into one poll at the time asked', async () => {
    const poll = vi.fn(async (_ids: string[]) => {});
    const hints = hintPolls(poll);
    for (let k = 0; k < 10; k++) hints.ask('wake-1', 0);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(poll).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(poll).toHaveBeenCalledTimes(1);

    hints.ask('wake-1', Date.now() + 60_000);
    hints.ask('wake-1', Date.now());
    await vi.advanceTimersByTimeAsync(59_999);
    expect(poll).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(poll).toHaveBeenCalledTimes(2);
    expect(poll).toHaveBeenLastCalledWith(['wake-1']);
  });

  // Purpose: stopping the mini app drops polls not yet started.
  it('drops waiting polls on stop', async () => {
    const poll = vi.fn(async (_ids: string[]) => {});
    const hints = hintPolls(poll);
    hints.ask('wake-1', 0);
    hints.ask('wake-2', 0);
    hints.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(poll).not.toHaveBeenCalled();
  });
});
