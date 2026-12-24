/**
 * Same-boot reconciliation (spec `space-computer-contract` §5.2 item 6, D1;
 * Security's condition for W15): it decides only about runs this home sent to
 * the boot that sent the status, and leaves every other run alone.
 */
import { describe, expect, it } from 'vitest';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';
import { reconcileSameBoot, type HomeRunRow } from '../same-boot.js';

const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const OTHER_HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH02';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const EARLIER_BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB00';
const run = (n: number) => `01KJXYKJYW4N8QGQ5W4GB6YR${String(n).padStart(2, '0')}`;

/** A run this home sent to this boot. */
const sent = (runId: string, status: HomeRunRow['status'] = 'starting'): HomeRunRow => ({
  runId,
  status,
  ownerEpoch: remoteRunOwner(HOST, BOOT),
  openedBy: 'caller',
});

/** A status from this boot. */
const status = (held: string[], owed: string[] = [], owedMore = false) => ({
  bootId: BOOT,
  held: held.map((runId) => ({ runId, rulesVersion: 1 })),
  owed,
  owedMore,
});

describe('reconcileSameBoot (D1)', () => {
  it('treats a held run as accepted, waits on an owed one, and re-sends one never received', () => {
    const runs = [sent(run(1)), sent(run(2)), sent(run(3))];
    expect(reconcileSameBoot(HOST, status([run(1)], [run(2)]), runs)).toEqual({
      decisions: [
        { runId: run(1), kind: 'held' },
        { runId: run(2), kind: 'owed' },
        { runId: run(3), kind: 'resend' },
      ],
      untouched: [],
    });
  });

  it('never re-sends a run that was already handed over, nor concludes from a cut owed list', () => {
    const runs = [sent(run(1), 'started'), sent(run(2))];
    expect(reconcileSameBoot(HOST, status([]), runs).decisions).toEqual([
      { runId: run(1), kind: 'not_live' },
      { runId: run(2), kind: 'resend' },
    ]);
    const full = Array.from(
      { length: 512 },
      (_, i) => `01KJXYKJYW4N8QGQ5W4G${String(i).padStart(6, '0')}`
    );
    expect(reconcileSameBoot(HOST, status([], full, true), [sent(run(2))]).decisions).toEqual([
      { runId: run(2), kind: 'unknown' },
    ]);
  });
});

describe('only runs this home sent (Security, W15)', () => {
  it('leaves a run the computer opened alone, even when it is held', () => {
    const opened: HomeRunRow = { ...sent(run(1)), openedBy: 'runtime' };
    expect(reconcileSameBoot(HOST, status([]), [opened])).toEqual({
      decisions: [],
      untouched: [],
    });
    expect(reconcileSameBoot(HOST, status([run(1)]), [opened])).toEqual({
      decisions: [],
      untouched: [run(1)],
    });
  });

  it('never adopts a run the home does not have: another home’s run is only reported', () => {
    expect(reconcileSameBoot(HOST, status([run(7)], [run(8)]), [])).toEqual({
      decisions: [],
      untouched: [run(7), run(8)],
    });
  });

  it('leaves runs of an earlier boot, or of another computer, to their own owners', () => {
    const earlier: HomeRunRow = { ...sent(run(1)), ownerEpoch: remoteRunOwner(HOST, EARLIER_BOOT) };
    const elsewhere: HomeRunRow = { ...sent(run(2)), ownerEpoch: remoteRunOwner(OTHER_HOST, BOOT) };
    const local: HomeRunRow = { ...sent(run(3)), ownerEpoch: 'boot-epoch-of-this-mac' };
    const result = reconcileSameBoot(HOST, status([], [run(1)]), [earlier, elsewhere, local]);
    expect(result).toEqual({ decisions: [], untouched: [run(1)] });
  });

  it('decides nothing about a run that is no longer live', () => {
    expect(reconcileSameBoot(HOST, status([]), [sent(run(1), 'ended')]).decisions).toEqual([]);
  });
});
