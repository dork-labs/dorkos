/**
 * Production shutdown must stop the package cache's retention owner
 * (DOR-2484). The owner's own semantics are tested with a real cache in
 * `package-cache-retention-lifetime.test.ts`; this pins that root calls it.
 * Startup failure exits the process instead: a removal cut short there leaves
 * a `.tmp-prune-*` folder the cache clears at its next start.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('../../index.ts', import.meta.url), 'utf8');

describe('marketplace cache retention root wiring', () => {
  it('stops the owner in normal shutdown after admission closes and before the lock is released', () => {
    const start = source.indexOf('async function shutdownServices(');
    const body = source.slice(start, source.indexOf('// Graceful shutdown', start));
    const stop = body.indexOf('await refs.marketplaceCacheRetention?.stop();');
    expect(stop).toBeGreaterThan(body.indexOf('mainRequestAdmission.close();'));
    expect(body.indexOf('refs.releaseInstanceLock?.();')).toBeGreaterThan(stop);
  });
});
