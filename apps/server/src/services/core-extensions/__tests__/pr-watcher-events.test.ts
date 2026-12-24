/**
 * PR Watcher with GitHub's events (spec `one-wake-and-watchers` O12, Security's
 * conditions 9 to 12): an event is a hint to poll early through the same poll,
 * so the ids, the budgets and the fallback are the poll's. Made-up repos and
 * people only, over the fakes in `pr-watcher-fixture.ts`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExtensionManifestSchema } from '@dorkos/extension-api';
import type { ExtensionConnectionEvent } from '@dorkos/extension-api/server';
import { T0, boot, github, wakeStore } from './pr-watcher-fixture.js';

/** A real macrotask, taken before the clock is faked: every pending promise has run by then. */
const realImmediate = setImmediate;
const settle = () => new Promise<void>((resolve) => realImmediate(resolve));

/** Move the faked clock on and let the early polls it starts finish. */
async function pass(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
}

let seq = 0;
function event(
  eventType: string,
  fields: ExtensionConnectionEvent['fields'],
  eventId = `evt-${++seq}`
): ExtensionConnectionEvent {
  return {
    eventId,
    service: 'github',
    eventType,
    title: 'A GitHub event',
    text: '',
    fields,
    receivedAt: new Date().toISOString(),
  };
}

const SITE = { 'repository.full_name': 'acme/site' };
const MINUTE = 60_000;

/**
 * Let the watch's first poll, at T0 + 2 minutes, find nothing, so it slows to
 * a 4-minute pace: the next scheduled read is T0 + 6, and a hint may read from
 * T0 + 4 (its fastest pace after the last read).
 */
async function quietFirstPoll(app: Awaited<ReturnType<typeof boot>>) {
  vi.setSystemTime(T0 + 2 * MINUTE);
  await app.tick();
}

/**
 * An hour of a stranger's comments on a watched pull request: a comment hint
 * every 18 seconds (200 in the hour) when `hints` is set, and the scheduled
 * tick every minute. Returns the GitHub reads the hour cost.
 */
async function hourOfComments(events: string[], hints: boolean): Promise<number> {
  vi.setSystemTime(T0);
  const gh = github();
  const app = await boot(gh, wakeStore(), { data: null });
  await app.call({ pr: 'acme/site#123', events });
  const start = gh.reads;
  for (let second = 6; second <= 3_600; second += 6) {
    await pass(6_000);
    if (hints && second % 18 === 0) {
      await app.deliver(
        event('GITHUB_ISSUE_COMMENT_CREATED_TRIGGER', { ...SITE, 'issue.number': 123 })
      );
    }
    if (second % 60 === 0) await app.tick();
  }
  return gh.reads - start;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('PR Watcher with GitHub events', () => {
  // Purpose: P22 with events (condition 9). The same change by event, by a redelivered
  // event and by the poll is one wake, with the poll's id, never the event's.
  it('wakes once for a change seen by event, by redelivery and by the poll', async () => {
    const gh = github();
    const wakes = wakeStore();
    const app = await boot(gh, wakes, { data: null });
    await app.call({ pr: 'acme/site#123' });
    await quietFirstPoll(app);
    gh.checks = [{ id: 2, name: 'test', status: 'completed', conclusion: 'failure' }];

    const checks = event('GITHUB_CHECK_SUITE_STATUS_CHANGED_TRIGGER', {
      ...SITE,
      'check_suite.head_sha': 'aaaaaaa1',
    });
    await app.deliver(checks);
    await pass(2 * MINUTE - 1);
    expect(wakes.api.fire).not.toHaveBeenCalled();
    await pass(1);
    expect(wakes.api.fire).toHaveBeenCalledTimes(1);

    // The change reset the pace, so the next scheduled read is as soon as a hint could read.
    await app.deliver(checks);
    expect(vi.getTimerCount()).toBe(0);
    vi.setSystemTime(T0 + 10 * MINUTE);
    await app.tick();

    expect(wakes.api.fire).toHaveBeenCalledTimes(1);
    expect([...wakes.regs.get('wake-1')!.fired.keys()]).toEqual(['checks-failed:aaaaaaa1:2']);
  });

  // Purpose: condition 10. Forty stranger reviews by event, then the merge event: the
  // reviews fold into the poll's budget and the merge still wakes the chat.
  it('still wakes for the merge after forty review events', async () => {
    const gh = github();
    const wakes = wakeStore();
    const app = await boot(gh, wakes, { data: null });
    await app.call({ pr: 'acme/site#123' });
    await quietFirstPoll(app);
    for (let k = 0; k < 40; k++) {
      gh.reviews.push({
        id: 500 + k,
        user: { login: 'stranger-test' },
        state: 'COMMENTED',
        body: 'spam',
      });
      await app.deliver(
        event('GITHUB_PULL_REQUEST_REVIEW_SUBMITTED_TRIGGER', {
          ...SITE,
          'pull_request.number': 123,
        })
      );
      await pass(2_000);
    }
    gh.pr = { ...gh.pr, state: 'closed', merged: true, merged_by: { login: 'robin-test' } };
    await app.deliver(
      event('GITHUB_PULL_REQUEST_STATE_CHANGED_TRIGGER', {
        owner: 'acme',
        repo: 'site',
        number: 123,
      })
    );
    await pass(40_000);

    // Every hint waited for the same early poll at T0 + 4, which found the merge.
    const reg = wakes.regs.get('wake-1')!;
    expect(reg.fired.get('merged')).toBe('PR #123 in acme/site was merged by robin-test.');
    expect(reg.state).toBe('fired');
    expect(reg.fired.size).toBe(1);
  });

  // Purpose: condition 10. A merge the wake store refuses for rate is not counted as
  // delivered, so the next poll fires it.
  it('fires a merge refused for rate on the next poll', async () => {
    const gh = github();
    const wakes = wakeStore();
    const app = await boot(gh, wakes, { data: null });
    await app.call({ pr: 'acme/site#123' });
    await quietFirstPoll(app);
    const fire = wakes.api.fire.getMockImplementation()!;
    wakes.api.fire.mockImplementationOnce(async () => {
      throw Object.assign(new Error('Too often.'), { code: 'rate_limited' });
    });
    gh.pr = { ...gh.pr, state: 'closed', merged: true, merged_by: { login: 'robin-test' } };
    await app.deliver(event('GITHUB_PULL_REQUEST_EVENT', { ...SITE, 'pull_request.number': 123 }));
    await pass(2 * MINUTE);
    expect(wakes.regs.get('wake-1')!.fired.size).toBe(0);
    expect(wakes.api.fire).toHaveBeenCalledTimes(1);

    wakes.api.fire.mockImplementation(fire);
    vi.setSystemTime(T0 + 7 * MINUTE);
    await app.tick();
    expect(wakes.regs.get('wake-1')!.fired.get('merged')).toBe(
      'PR #123 in acme/site was merged by robin-test.'
    );
  });

  // Purpose: condition 11. An event for a pull request nobody watches costs no read,
  // stores nothing and schedules nothing.
  it('ignores an event for a pull request it does not watch', async () => {
    const gh = github();
    const wakes = wakeStore();
    const saved = { data: null as unknown };
    const app = await boot(gh, wakes, saved);
    await app.call({ pr: 'acme/site#123' });
    const before = structuredClone(saved.data);
    const reads = gh.reads;
    wakes.api.list.mockClear();

    await app.deliver(
      event('GITHUB_ISSUE_COMMENT_CREATED_TRIGGER', { ...SITE, 'issue.number': 999 })
    );
    await app.deliver(
      event('GITHUB_PULL_REQUEST_EVENT', {
        'repository.full_name': 'acme/other',
        'pull_request.number': 123,
      })
    );
    expect(vi.getTimerCount()).toBe(0);
    await pass(60_000);

    expect(gh.reads).toBe(reads);
    expect(wakes.api.list).not.toHaveBeenCalled();
    expect(saved.data).toEqual(before);
  });

  // Purpose: Security's pace condition (b). A stranger's 200 comments in an hour on a
  // watch that did not choose comments cost no read beyond the poll's own.
  it('spends no reads on comment hints for a watch without comments', async () => {
    const pollAlone = await hourOfComments(['merged', 'review'], false);
    const withHints = await hourOfComments(['merged', 'review'], true);
    expect(withHints).toBe(pollAlone);
    expect(vi.getTimerCount()).toBe(0);
  });

  // Purpose: Security's pace condition (a). With comments chosen, 200 comment hints in an
  // hour poll no faster than the poll's fastest pace: at most 30 polls of 4 reads.
  it('polls at most at the fastest pace however many comment hints come', async () => {
    const events = ['merged', 'closed', 'checks_failed', 'review', 'comment'];
    const pollAlone = await hourOfComments(events, false);
    const withHints = await hourOfComments(events, true);
    expect(withHints).toBeGreaterThan(pollAlone);
    expect(withHints).toBeLessThanOrEqual(30 * 4);
  });

  // Purpose: condition 12. The manifest names exactly the catalog's five GitHub event
  // slugs and still validates.
  it('declares exactly the five GitHub event slugs', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const raw = fs.readFileSync(
      path.resolve(here, '../../../core-extensions/pr-watcher/extension.json'),
      'utf-8'
    );
    const manifest = ExtensionManifestSchema.parse(JSON.parse(raw));
    expect(manifest.serverCapabilities?.connections?.[0]?.events).toEqual([
      'GITHUB_PULL_REQUEST_EVENT',
      'GITHUB_PULL_REQUEST_STATE_CHANGED_TRIGGER',
      'GITHUB_PULL_REQUEST_REVIEW_SUBMITTED_TRIGGER',
      'GITHUB_ISSUE_COMMENT_CREATED_TRIGGER',
      'GITHUB_CHECK_SUITE_STATUS_CHANGED_TRIGGER',
    ]);
  });
});
