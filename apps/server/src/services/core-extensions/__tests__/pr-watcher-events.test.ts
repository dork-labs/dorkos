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
    gh.checks = [{ id: 2, name: 'test', status: 'completed', conclusion: 'failure' }];

    const checks = event('GITHUB_CHECK_SUITE_STATUS_CHANGED_TRIGGER', {
      ...SITE,
      'check_suite.head_sha': 'aaaaaaa1',
    });
    await app.deliver(checks);
    await pass(5_000);
    expect(wakes.api.fire).toHaveBeenCalledTimes(1);

    await app.deliver(checks);
    await pass(30_000);
    vi.setSystemTime(T0 + 10 * 60_000);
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
    await pass(30_000);

    const reg = wakes.regs.get('wake-1')!;
    expect(reg.fired.get('merged')).toBe('PR #123 in acme/site was merged by robin-test.');
    expect(reg.state).toBe('fired');
    // About 80 seconds of events is three or four early polls, two wakes each at most.
    expect(reg.fired.size - 1).toBeLessThanOrEqual(8);
  });

  // Purpose: condition 10. A merge the wake store refuses for rate is not counted as
  // delivered, so the next poll fires it.
  it('fires a merge refused for rate on the next poll', async () => {
    const gh = github();
    const wakes = wakeStore();
    const app = await boot(gh, wakes, { data: null });
    await app.call({ pr: 'acme/site#123' });
    const fire = wakes.api.fire.getMockImplementation()!;
    wakes.api.fire.mockImplementationOnce(async () => {
      throw Object.assign(new Error('Too often.'), { code: 'rate_limited' });
    });
    gh.pr = { ...gh.pr, state: 'closed', merged: true, merged_by: { login: 'robin-test' } };
    await app.deliver(event('GITHUB_PULL_REQUEST_EVENT', { ...SITE, 'pull_request.number': 123 }));
    await pass(5_000);
    expect(wakes.regs.get('wake-1')!.fired.size).toBe(0);
    expect(wakes.api.fire).toHaveBeenCalledTimes(1);

    wakes.api.fire.mockImplementation(fire);
    vi.setSystemTime(T0 + 5 * 60_000);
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
