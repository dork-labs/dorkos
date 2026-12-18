import { describe, expect, it } from 'vitest';

import { buildExceptionEvent } from '../error-report.js';
import { createErrorRateLimiter, exceptionSignature } from '../error-rate-limit.js';

/** A crash event thrown from `fn` in `file`, as the server would build it. */
function crash(file: string, fn = 'handler', surface: 'server' | 'desktop' = 'server') {
  const error = new TypeError('boom');
  error.stack = `TypeError: boom\n    at ${fn} (/srv/dorkos/${file}:10:5)\n    at main (/srv/dorkos/index.js:1:1)`;
  return buildExceptionEvent({
    error,
    release: 'dorkos@1.0.0',
    environment: 'test',
    surface,
    os: 'darwin-arm64',
    cwd: '/srv/dorkos',
    distinctId: 'install-1',
    dorkosVersion: '1.0.0',
  });
}

/** A clock the test moves by hand. */
function clock(start = 0) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

describe('exceptionSignature', () => {
  it('is the same for the same crash and differs by place, type or surface', () => {
    expect(exceptionSignature(crash('a.js'))).toBe(exceptionSignature(crash('a.js')));
    expect(exceptionSignature(crash('a.js'))).not.toBe(exceptionSignature(crash('b.js')));
    expect(exceptionSignature(crash('a.js'))).not.toBe(
      exceptionSignature(crash('a.js', 'handler', 'desktop'))
    );
  });
});

describe('createErrorRateLimiter', () => {
  it('lets a signature through up to its limit per window, then refuses it', () => {
    const limiter = createErrorRateLimiter({ perSignature: 3, now: clock().now });
    const allowed = Array.from({ length: 5 }, () => limiter.allow(crash('a.js')));
    expect(allowed).toEqual([true, true, true, false, false]);
  });

  it('counts each signature on its own', () => {
    const limiter = createErrorRateLimiter({ perSignature: 1, now: clock().now });
    expect(limiter.allow(crash('a.js'))).toBe(true);
    expect(limiter.allow(crash('a.js'))).toBe(false);
    expect(limiter.allow(crash('b.js'))).toBe(true);
  });

  it('lets a signature through again once its window has passed', () => {
    const time = clock();
    const limiter = createErrorRateLimiter({ perSignature: 1, windowMs: 1000, now: time.now });
    expect(limiter.allow(crash('a.js'))).toBe(true);
    time.advance(999);
    expect(limiter.allow(crash('a.js'))).toBe(false);
    time.advance(1);
    expect(limiter.allow(crash('a.js'))).toBe(true);
  });

  it('caps every signature together, so a stream of distinct crashes is bounded too', () => {
    const limiter = createErrorRateLimiter({ perSignature: 5, total: 3, now: clock().now });
    const allowed = ['a', 'b', 'c', 'd', 'e'].map((f) => limiter.allow(crash(`${f}.js`)));
    expect(allowed).toEqual([true, true, true, false, false]);
  });

  it('remembers a bounded number of signatures', () => {
    const limiter = createErrorRateLimiter({
      perSignature: 1,
      total: 1000,
      maxSignatures: 2,
      now: clock().now,
    });
    expect(limiter.allow(crash('a.js'))).toBe(true);
    expect(limiter.allow(crash('b.js'))).toBe(true);
    // A third pushes out the oldest, so the first is new again.
    expect(limiter.allow(crash('c.js'))).toBe(true);
    expect(limiter.allow(crash('a.js'))).toBe(true);
  });
});
