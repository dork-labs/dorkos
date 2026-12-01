/**
 * @vitest-environment node
 *
 * A copy of this computer that its home turned away (spec
 * `space-computer-contract` §4.4, step W7, Security's C4): named and audited
 * once per run of refusals, however many times it redials and proves itself;
 * never a reason to stop dialling; stretched after 24 hours like any run of
 * refusals; and ended only when its home takes a status.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../../../../lib/logger.js';
import { RELAY_REFUSED_STRETCH_AFTER_MS, RELAY_REFUSED_WAIT_MS } from '../relay-backoff.js';
import { RelayKeepUp } from '../relay-keep-up.js';

describe('RelayKeepUp, a refused copy', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('names and audits a run of refusals once, keeps dialling, and forgets it once the home takes a status', () => {
    const warned = vi.spyOn(logger, 'warn');
    const audited: string[] = [];
    const keep = new RelayKeepUp({ now: () => Date.now(), random: () => 0 }, (refusal) =>
      audited.push(refusal)
    );
    keep.start();
    const redial = vi.fn();
    for (let dial = 0; dial < 3; dial += 1) {
      keep.proved();
      keep.ended('duplicate', redial);
      vi.runOnlyPendingTimers();
    }
    expect(redial).toHaveBeenCalledTimes(3);
    const named = warned.mock.calls.filter(([line]) => String(line).includes('Another copy'));
    expect(named).toHaveLength(1);
    expect(audited).toEqual(['duplicate']);
    expect(keep.homeProblem).toBe('duplicate');

    keep.proved();
    keep.accepted();
    expect(keep.homeProblem).toBeNull();
    warned.mockRestore();
  });

  it('stretches the wait after a day of refusals, proved dials and all', () => {
    const keep = new RelayKeepUp({ now: () => Date.now(), random: () => 0 }, () => undefined);
    keep.start();
    const waits: number[] = [];
    const startedAt = Date.now();
    let last = Date.now();
    const redial = () => {
      waits.push(Date.now() - last);
      last = Date.now();
    };
    while (Date.now() - startedAt < RELAY_REFUSED_STRETCH_AFTER_MS + RELAY_REFUSED_WAIT_MS * 3) {
      keep.proved();
      keep.ended('duplicate', redial);
      vi.runOnlyPendingTimers();
    }
    expect(waits.at(-1)).toBe(RELAY_REFUSED_WAIT_MS);

    // Then a home that takes no status (the experiment off, an older home):
    // the proved connection ends the run, and the next drop is not stretched.
    keep.proved();
    keep.accepted();
    expect(keep.homeProblem).toBeNull();
    keep.ended(null, redial);
    vi.runOnlyPendingTimers();
    expect(waits.at(-1)).toBeLessThan(RELAY_REFUSED_WAIT_MS);
  });
});
