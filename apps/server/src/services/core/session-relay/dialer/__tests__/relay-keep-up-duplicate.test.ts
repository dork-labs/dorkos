/**
 * @vitest-environment node
 *
 * A copy of this computer that its home turned away (spec
 * `space-computer-contract` §4.4, step W7, Security's Q2): named once per run
 * of refusals, however many times it redials and proves itself, and never a
 * reason to stop dialling. Its home taking a status ends the run.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../../../../lib/logger.js';
import { RelayKeepUp } from '../relay-keep-up.js';

describe('RelayKeepUp, a refused copy', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('names a run of refusals once, keeps dialling, and forgets it once the home takes a status', () => {
    const warned = vi.spyOn(logger, 'warn');
    const keep = new RelayKeepUp({ now: () => Date.now(), random: () => 0 }, () => undefined);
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
    expect(keep.homeProblem).toBe('duplicate');

    keep.proved();
    keep.accepted();
    expect(keep.homeProblem).toBeNull();
    warned.mockRestore();
  });
});
