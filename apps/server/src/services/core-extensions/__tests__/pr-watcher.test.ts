/**
 * PR Watcher, the core mini app, through `ctx` alone (spec
 * `one-wake-and-watchers` P20, P21, P32), over the fakes in
 * `pr-watcher-fixture.ts`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { T0, boot, github, wakeStore } from './pr-watcher-fixture.js';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('PR Watcher', () => {
  // Purpose: P20. A merge while DorkOS is down is one wake after it boots, and the watch ends with it.
  it('wakes the chat once for a merge that happened while DorkOS was down', async () => {
    const gh = github();
    const wakes = wakeStore();
    const saved = { data: null as unknown };
    const first = await boot(gh, wakes, saved);
    expect(await first.call({ pr: 'acme/site#123' })).toBe(
      'Watching PR #123 in acme/site until 2026-01-12 10:00 UTC. This chat wakes when it changes.'
    );
    expect(wakes.api.register).toHaveBeenCalledWith(
      expect.objectContaining({
        callId: 'call-1',
        label: 'PR #123 in acme/site',
        watches: 'acme/site#123',
      })
    );

    gh.pr = { ...gh.pr, state: 'closed', merged: true, merged_by: { login: 'robin-test' } };
    vi.setSystemTime(T0 + 10 * 60_000);
    const second = await boot(gh, wakes, saved);
    await second.tick();
    await second.tick();

    const reg = wakes.regs.get('wake-1')!;
    expect([...reg.fired.values()]).toEqual(['PR #123 in acme/site was merged by robin-test.']);
    expect(reg.state).toBe('fired');
    expect(wakes.api.fire).toHaveBeenCalledTimes(1);
    expect(saved.data).toEqual({ watches: {} });
  });

  // Purpose: P22 through the app: a failure seen on three polls is one wake, and a review is its own.
  it('fires a check failure once however often it is seen, then a review', async () => {
    const gh = github();
    const wakes = wakeStore();
    const app = await boot(gh, wakes, { data: null });
    await app.call({ pr: 'https://github.com/acme/site/pull/123' });
    gh.checks = [{ id: 2, name: 'test', status: 'completed', conclusion: 'failure' }];
    for (let i = 1; i <= 3; i++) {
      vi.setSystemTime(T0 + i * 31 * 60_000);
      await app.tick();
    }
    gh.reviews = [{ id: 7, user: { login: 'robin-test' }, state: 'APPROVED', body: 'Nice.' }];
    vi.setSystemTime(T0 + 4 * 31 * 60_000);
    await app.tick();
    expect([...wakes.regs.get('wake-1')!.fired.entries()]).toEqual([
      ['checks-failed:aaaaaaa1:2', 'Checks failed on aaaaaaa: test.'],
      ['review:7', 'robin-test left a review: approved. Nice.'],
    ]);
  });

  // Purpose: P21. No connection, or one not allowed, is one message; a merged PR registers nothing.
  it('says how to connect GitHub, and that a merged PR is already merged', async () => {
    const gh = github();
    gh.granted = false;
    const wakes = wakeStore();
    const app = await boot(gh, wakes, { data: null });
    expect(await app.call({ pr: 'acme/site#123' })).toBe(
      'Connect GitHub and allow PR Watcher to read it in Settings, then ask again.'
    );
    gh.granted = true;
    gh.pr = { ...gh.pr, state: 'closed', merged: true };
    expect(await app.call({ pr: 'acme/site#123' })).toBe('PR #123 in acme/site is already merged.');
    expect(wakes.api.register).not.toHaveBeenCalled();
    expect(gh.reads).toBe(1);
  });

  // Purpose: P32. A read refused for spend ends the watch with one last wake that says so.
  it('stops with one last wake when a spending limit refuses its reads', async () => {
    const gh = github();
    const wakes = wakeStore();
    const app = await boot(gh, wakes, { data: null });
    await app.call({ pr: 'acme/site#123' });
    gh.spendRefused = true;
    vi.setSystemTime(T0 + 3 * 60_000);
    await app.tick();
    const reg = wakes.regs.get('wake-1')!;
    expect([...reg.fired.values()]).toEqual([
      'PR Watcher stopped watching PR #123 in acme/site: a spending limit refused its reads.',
    ]);
    expect(reg.state).toBe('fired');
  });

  // Purpose: strangers' reviews on a public PR, past the store's 30 fires an hour, never
  // keep the merge wake from the chat.
  it('still wakes the chat for the merge after an hour of review floods', async () => {
    const gh = github();
    const wakes = wakeStore();
    const app = await boot(gh, wakes, { data: null });
    await app.call({ pr: 'acme/site#123' });
    let id = 500;
    let now = T0;
    for (let poll = 0; poll < 30; poll++) {
      for (let k = 0; k < 40; k++) {
        gh.reviews.push({
          id: id++,
          user: { login: 'stranger-test' },
          state: 'COMMENTED',
          body: 'spam',
        });
      }
      now += 2 * 60_000;
      vi.setSystemTime(now);
      await app.tick();
    }
    gh.pr = { ...gh.pr, state: 'closed', merged: true, merged_by: { login: 'robin-test' } };
    now += 31 * 60_000;
    vi.setSystemTime(now);
    await app.tick();
    const reg = wakes.regs.get('wake-1')!;
    expect(reg.fired.get('merged')).toBe('PR #123 in acme/site was merged by robin-test.');
    expect(reg.state).toBe('fired');
  });

  // Purpose: the mini app may not import a package, so it carries a copy of the package's
  // core; any change to the watch has to land in both, byte for byte.
  it('carries an exact copy of the pr-watch package core', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const copy = fs.readFileSync(
      path.resolve(here, '../../../core-extensions/pr-watcher/watch-core.ts')
    );
    const source = fs.readFileSync(
      path.resolve(here, '../../../../../../packages/pr-watch/src/watch-core.ts')
    );
    expect(copy.equals(source), 'Run `pnpm --filter @dorkos/pr-watch sync`.').toBe(true);
  });

  // Purpose: a watch a person stopped is dropped before it costs a read.
  it('drops a watch that was cancelled, without reading GitHub', async () => {
    const gh = github();
    const wakes = wakeStore();
    const saved = { data: null as unknown };
    const app = await boot(gh, wakes, saved);
    await app.call({ pr: 'acme/site#123' });
    Object.assign(wakes.regs.get('wake-1')!, { state: 'cancelled', endedBy: 'person' });
    const before = gh.reads;
    vi.setSystemTime(T0 + 3 * 60_000);
    await app.tick();
    expect(gh.reads).toBe(before);
    expect(saved.data).toEqual({ watches: {} });
  });
});
