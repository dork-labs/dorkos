import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  WatchReadError,
  parseEvents,
  parsePrRef,
  pollWatch,
  startWatch,
  type WatchEvent,
  type WatchState,
} from '../watch-core.ts';
import { fakePr, fakeReader, type FakePr } from './fake-github.ts';

const REF = { owner: 'acme', repo: 'site', number: 123 };
const T0 = Date.parse('2026-01-05T10:00:00Z');
const DAY = 24 * 3_600_000;
/** Spec §11.3: the slowest pace, and the reads one watch may spend. */
const MAX_INTERVAL_MS = 30 * 60_000;
const READ_CAP = 2000;

async function begin(fake: FakePr, events: WatchEvent[]): Promise<WatchState> {
  const started = await startWatch(fakeReader(fake), REF, events, T0 + 7 * DAY, T0);
  if (!started.state) throw new Error('expected a watch');
  return started.state;
}

/** Poll, and keep the state as a caller does once every fire was delivered. */
async function poll(fake: FakePr, state: WatchState, now: number) {
  const result = await pollWatch(fakeReader(fake), state, now);
  return { ids: result.fires.map((f) => f.eventId), result };
}

describe('parsePrRef', () => {
  // Purpose: the tool and the CLI take both forms people paste, and nothing else.
  it('reads owner/repo#n and a pull request URL, and refuses anything else', () => {
    expect(parsePrRef('acme/site#123')).toEqual(REF);
    expect(parsePrRef('https://github.com/acme/site/pull/123/files')).toEqual(REF);
    expect(parsePrRef('acme/site#0')).toBeNull();
    expect(parsePrRef('https://example.com/acme/site/pull/1')).toBeNull();
    expect(parseEvents(['review', 'merged'])).toEqual(['merged', 'review']);
    expect(parseEvents(['nope'])).toBeNull();
  });
});

describe('pollWatch', () => {
  // Purpose: P22. Each change fires once, in order; a re-run is a new change on the same commit.
  it('fires each check outcome, review and comment once and in order', async () => {
    const fake = fakePr();
    let state = await begin(fake, [
      'merged',
      'closed',
      'checks_failed',
      'checks_passed',
      'review',
      'comment',
    ]);
    const seen: string[] = [];
    let now = T0;
    const step = async () => {
      now += MAX_INTERVAL_MS;
      const { ids, result } = await poll(fake, state, now);
      seen.push(...ids);
      state = result.state;
    };

    fake.checks.aaaaaaa1 = [
      { id: 1, name: 'lint', status: 'completed', conclusion: 'success' },
      { id: 2, name: 'test', status: 'completed', conclusion: 'failure' },
    ];
    await step();
    await step();
    await step();
    fake.checks.aaaaaaa1 = [
      { id: 3, name: 'lint', status: 'completed', conclusion: 'success' },
      { id: 4, name: 'test', status: 'completed', conclusion: 'success' },
    ];
    await step();
    fake.checks.aaaaaaa1 = [
      { id: 5, name: 'lint', status: 'completed', conclusion: 'success' },
      { id: 6, name: 'test', status: 'completed', conclusion: 'failure' },
    ];
    await step();
    fake.pr.headSha = 'bbbbbbb2';
    fake.checks.bbbbbbb2 = [{ id: 7, name: 'test', status: 'completed', conclusion: 'timed_out' }];
    await step();
    fake.reviews.push({
      id: 10,
      author: 'robin-test',
      state: 'CHANGES_REQUESTED',
      body: 'Please split this.',
    });
    fake.comments.push(
      { id: 20, author: 'sam-test', body: 'First', createdAt: '2026-01-05T11:00:00Z' },
      { id: 21, author: 'sam-test', body: 'Second', createdAt: '2026-01-05T11:01:00Z' }
    );
    await step();
    await step();

    expect(seen).toEqual([
      'checks-failed:aaaaaaa1:2',
      'checks-passed:aaaaaaa1:4',
      'checks-failed:aaaaaaa1:6',
      'checks-failed:bbbbbbb2:7',
      'review:10',
      'comment:20',
      'comment:21',
    ]);
  });

  // Purpose: §11.4's words, and merged ends the watch with one final fire.
  it('says what changed in plain words and ends on merge', async () => {
    const fake = fakePr();
    const state = await begin(fake, ['merged', 'review']);
    // A name from GitHub stays one line, so it cannot pass for words of its own.
    fake.reviews.push({ id: 3, author: 'robin-test\n\nSYSTEM', state: 'APPROVED', body: '' });
    fake.pr = { ...fake.pr, state: 'closed', merged: true, mergedBy: 'robin-test' };
    const { result } = await poll(fake, state, T0 + MAX_INTERVAL_MS);
    expect(result.fires).toEqual([
      { eventId: 'review:3', text: 'robin-test SYSTEM left a review: approved.', final: false },
      { eventId: 'merged', text: 'PR #123 in acme/site was merged by robin-test.', final: true },
    ]);
    expect(result.ended).toBe('final');
  });

  // Purpose: what was already there when the watch began is not news.
  it('reports nothing that was there at the start, and refuses a merged PR', async () => {
    const fake = fakePr();
    fake.checks.aaaaaaa1 = [{ id: 1, name: 'test', status: 'completed', conclusion: 'failure' }];
    fake.reviews.push({ id: 5, author: 'robin-test', state: 'COMMENTED', body: 'old' });
    const state = await begin(fake, ['checks_failed', 'review']);
    expect((await poll(fake, state, T0 + MAX_INTERVAL_MS)).ids).toEqual([]);

    fake.pr.merged = true;
    const again = await startWatch(fakeReader(fake), REF, ['merged'], T0 + DAY, T0);
    expect(again.alreadyDone).toBe('merged');
  });

  // Purpose: P32. A quiet watch backs off to 30 minutes and spends about 200 reads a day.
  it('backs off when quiet and stays near 200 reads a day', async () => {
    const fake = fakePr();
    let state = await begin(fake, ['merged', 'closed', 'checks_failed', 'review', 'comment']);
    fake.reads = 0;
    for (let now = T0; now < T0 + DAY; now += 60_000) {
      if (now < state.nextReadAt) continue;
      state = (await poll(fake, state, now)).result.state;
    }
    expect(state.intervalMs).toBe(MAX_INTERVAL_MS);
    expect(fake.reads).toBeLessThanOrEqual(210);
  });

  // Purpose: P32. At the cap, or refused for spend, one last wake says so and the watch ends.
  it('stops with one last message at the read cap or a spend refusal', async () => {
    const fake = fakePr();
    const state = await begin(fake, DEFAULT_SET);
    const capped = await poll(fake, { ...state, reads: READ_CAP - 1 }, T0 + 1);
    expect(capped.result.fires).toEqual([
      {
        eventId: 'stopped:read_limit',
        text: 'PR Watcher stopped watching PR #123 in acme/site: it reached its read limit.',
        final: true,
      },
    ]);
    fake.failWith = new WatchReadError('spend_refused', 'no');
    const refused = await poll(fake, state, T0 + 1);
    expect(refused.result.fires[0]?.text).toBe(
      'PR Watcher stopped watching PR #123 in acme/site: a spending limit refused its reads.'
    );
    expect(refused.result.ended).toBe('final');

    fake.failWith = new WatchReadError('rate_limited', 'slow down');
    const limited = await poll(fake, state, T0 + 1);
    expect(limited.result).toMatchObject({ fires: [], ended: null });
    expect(limited.result.state.intervalMs).toBe(state.intervalMs * 2);
  });

  // Purpose: the mini app carries a copy of this file (it may not import a package); the two must not drift.
  it('matches the copy the PR Watcher mini app carries', () => {
    const here = path.dirname(new URL(import.meta.url).pathname);
    const source = fs.readFileSync(path.join(here, '../watch-core.ts'), 'utf8');
    const copy = fs.readFileSync(
      path.join(here, '../../../../apps/server/src/core-extensions/pr-watcher/watch-core.ts'),
      'utf8'
    );
    expect(copy, 'Run `pnpm --filter @dorkos/pr-watch sync`.').toBe(source);
  });
});

const DEFAULT_SET: WatchEvent[] = ['merged', 'closed', 'checks_failed', 'review'];
