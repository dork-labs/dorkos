/**
 * A program's levels (DOR-5313) are the Files & commands picker's stops, word
 * for word and pair for pair, plus "Read only" below them. The server holds
 * its own copy (`PROGRAM_LEVELS` in `@dorkos/shared/program-schemas`) and the
 * picker draws `CANONICAL_TRUST_STOPS`; this keeps the two in step, so moving
 * a stop's label or reach in one place reds until the other follows.
 */
import { describe, expect, it } from 'vitest';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { CANONICAL_TRUST_STOPS, stopLabel } from '@/layers/shared/ui';

describe('a program’s levels and the Files & commands picker', () => {
  it('name each picker stop as the picker does, with the same pair', () => {
    const fromPicker = Object.fromEntries(
      CANONICAL_TRUST_STOPS.map((stop) => [
        stopLabel(stop.stop),
        { asks: stop.asks, reach: stop.reach },
      ])
    );
    const { 'Read only': lowest, ...stops } = PROGRAM_LEVELS;
    expect(stops).toEqual(fromPicker);
    expect(lowest).toEqual({ asks: 'always', reach: 'read' });
  });
});
