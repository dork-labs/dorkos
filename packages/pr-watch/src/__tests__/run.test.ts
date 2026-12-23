import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { run, type RunDeps } from '../run.ts';
import { fakeFetch, fakePr, type FakePr } from './fake-github.ts';

const T0 = Date.parse('2026-01-05T10:00:00Z');
const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

/**
 * The outside world for one run. Each `sleep` lets `onSleep` change the pull
 * request, then moves the clock on.
 */
function world(fake: FakePr, onSleep: (n: number) => void = () => {}) {
  const out: string[] = [];
  const err: string[] = [];
  const execs: Array<{ program: string; input: string }> = [];
  const posts: Array<{ url: string; body: string }> = [];
  let now = T0;
  let sleeps = 0;
  const deps: RunDeps = {
    env: { GH_TOKEN: 'test-token' },
    fetch: fakeFetch(fake, posts),
    now: () => now,
    sleep: async (ms) => {
      now += ms;
      onSleep(++sleeps);
    },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    exec: async (program, input) => {
      execs.push({ program, input });
      return 0;
    },
    ghToken: () => null,
  };
  return { deps, out, err, execs, posts };
}

describe('pr-watch', () => {
  // Purpose: the CLI alone watches a PR to its end and prints each change once.
  it('prints each change and exits 0 once the pull request merges', async () => {
    const fake = fakePr();
    const w = world(fake, (n) => {
      if (n === 1)
        fake.checks.aaaaaaa1 = [
          { id: 9, name: 'test', status: 'completed', conclusion: 'failure' },
        ];
      if (n === 3) fake.pr = { ...fake.pr, state: 'closed', merged: true, mergedBy: 'robin-test' };
    });
    const code = await run(['acme/site#123'], w.deps);
    expect(code).toBe(0);
    expect(w.out).toEqual([
      'acme/site#123: Checks failed on aaaaaaa: test.',
      'acme/site#123: PR #123 in acme/site was merged by robin-test.',
    ]);
  });

  // Purpose: --exec and --webhook get the same JSON message, with no shell in between.
  it('hands each change to a program and a web address as JSON', async () => {
    const fake = fakePr();
    const w = world(fake, () => {
      fake.pr = { ...fake.pr, state: 'closed' };
    });
    const code = await run(
      [
        'https://github.com/acme/site/pull/123',
        '--exec',
        'notify-me',
        '--webhook',
        'https://hooks.example.test/pr',
        '--json',
      ],
      w.deps
    );
    expect(code).toBe(0);
    const message = {
      pr: 'acme/site#123',
      eventId: 'closed',
      text: 'PR #123 in acme/site was closed without merging.',
      final: true,
    };
    expect(w.execs).toEqual([{ program: 'notify-me', input: JSON.stringify(message) }]);
    expect(w.posts).toEqual([
      { url: 'https://hooks.example.test/pr', body: JSON.stringify(message) },
    ]);
    expect(w.out.map((l) => JSON.parse(l))).toEqual([message]);
  });

  // Purpose: a scheduled job with --state --once reports a change once across runs.
  it('keeps state between --once runs so nothing is reported twice', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pr-watch-'));
    dirs.push(dir);
    const stateFile = path.join(dir, 'state.json');
    const fake = fakePr();
    const args = ['acme/site#123', '--events', 'review', '--state', stateFile, '--once'];
    expect(await run(args, world(fake).deps)).toBe(0);
    fake.reviews.push({ id: 4, author: 'robin-test', state: 'APPROVED', body: 'Ship it' });
    const second = world(fake);
    await run(args, second.deps);
    const third = world(fake);
    await run(args, third.deps);
    expect(second.out).toEqual(['acme/site#123: robin-test left a review: approved. Ship it']);
    expect(third.out).toEqual([]);
  });

  // Purpose: a program that fails to take a change gets it again; the state is not moved past it.
  it('retries a change a program did not take', async () => {
    const fake = fakePr();
    let attempts = 0;
    const w = world(fake, () => {
      fake.pr = { ...fake.pr, state: 'closed' };
    });
    w.deps.exec = async () => (++attempts === 1 ? 1 : 0);
    expect(await run(['acme/site#123', '--exec', 'flaky'], w.deps)).toBe(0);
    expect(attempts).toBe(2);
  });

  // Purpose: usage errors name the problem and exit 2; a settled PR is said once.
  it('explains bad input and an already merged pull request', async () => {
    const fake = fakePr();
    const bad = world(fake);
    expect(await run(['acme/site'], bad.deps)).toBe(2);
    expect(bad.err[0]).toContain('Not a pull request');
    expect(await run(['acme/site#123', '--events', 'deploys'], bad.deps)).toBe(2);
    expect(await run(['acme/site#123', '--webhook', 'file:///etc/passwd'], bad.deps)).toBe(2);
    // The token goes to --api-url, so plain http is refused off this computer.
    expect(await run(['acme/site#123', '--api-url', 'http://ghe.example.test'], bad.deps)).toBe(2);

    fake.pr.merged = true;
    const done = world(fake);
    expect(await run(['acme/site#123'], done.deps)).toBe(0);
    expect(done.err).toEqual(['PR #123 in acme/site is already merged.']);
  });

  // Purpose: the token goes only to GitHub, in its Authorization header: never printed,
  // never in the JSON, never to a program or a web address, not even when a read fails.
  it('never shows the token anywhere but the GitHub request', async () => {
    const token = 'made-up-token-7f3a';
    const fake = fakePr();
    const w = world(fake, () => {
      fake.pr = { ...fake.pr, state: 'closed' };
    });
    w.deps.env = { GH_TOKEN: token };
    w.deps.ghToken = () => null;
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const inner = w.deps.fetch;
    w.deps.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(input), init });
      return inner(input, init);
    }) as typeof globalThis.fetch;
    const args = [
      'acme/site#123',
      '--json',
      '--exec',
      'notify-me',
      '--webhook',
      'https://hooks.example.test/pr',
    ];
    expect(await run(args, w.deps)).toBe(0);

    // A fetch that fails with the request, header and all, in its own message.
    const healthy = w.deps.fetch;
    w.deps.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(input), init });
      throw new Error(`request to ${String(input)} failed (Authorization: Bearer ${token})`);
    }) as typeof globalThis.fetch;
    expect(await run(['acme/site#123'], w.deps)).toBe(1);

    // GitHub refusing the token.
    w.deps.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(input), init });
      return new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 });
    }) as typeof globalThis.fetch;
    expect(await run(['acme/site#123'], w.deps)).toBe(1);
    w.deps.fetch = healthy;

    for (const call of seen) {
      const headers = JSON.stringify(call.init?.headers ?? {});
      if (call.url.startsWith('https://api.github.com/')) {
        expect(headers).toContain(`Bearer ${token}`);
      } else {
        expect(headers).not.toContain(token);
      }
      expect(call.url).not.toContain(token);
      expect(String(call.init?.body ?? '')).not.toContain(token);
    }
    expect(seen.some((c) => c.url === 'https://hooks.example.test/pr')).toBe(true);
    const shown = JSON.stringify([w.out, w.err, w.execs, w.posts]);
    expect(shown).not.toContain(token);
  });
});
