/**
 * What the "Updating your data" page says: the elapsed format, the step and its
 * bar, the state before the step is known, and the failed notice. Pure; the
 * page itself is checked for its one live region.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import type { DataUpdateView } from '../../shared/data-update-page';
import { describeDataUpdateView, formatElapsed } from '../data-update-view';

const OPENED = 1_000_000;
const running = (step: number | null, total: number | null): DataUpdateView => ({
  state: 'running',
  openedAt: OPENED,
  step,
  total,
});

describe('formatElapsed', () => {
  it('writes seconds, then minutes and seconds, then hours and minutes, without a zero last part', () => {
    expect(formatElapsed(12_400)).toBe('12 s');
    expect(formatElapsed(59_999)).toBe('59 s');
    expect(formatElapsed(120_000)).toBe('2 min');
    expect(formatElapsed(130_000)).toBe('2 min 10 s');
    expect(formatElapsed(3_599_000)).toBe('59 min 59 s');
    expect(formatElapsed(3_600_000)).toBe('1 h');
    expect(formatElapsed(3_840_000)).toBe('1 h 4 min');
  });
});

describe('describeDataUpdateView', () => {
  it('shows the step, one bar segment per step, and time since the window opened', () => {
    const page = describeDataUpdateView(running(2, 5), OPENED + 130_000);
    expect(page).toMatchObject({
      state: 'running',
      step: 'Step 2 of 5',
      elapsed: '2 min 10 s',
      segments: ['done', 'now', 'todo', 'todo', 'todo'],
    });
  });

  it('shows only the time while the step or total is unknown: no step, no bar', () => {
    for (const view of [running(null, null), running(null, 5)]) {
      const page = describeDataUpdateView(view, OPENED + 12_000);
      expect(page).toMatchObject({ step: null, segments: [], elapsed: '12 s' });
    }
  });

  it('names the step that stopped, and carries the raw error as it is', () => {
    const error = 'SQLITE_FULL: database or disk is full';
    const page = describeDataUpdateView(
      { state: 'failed', openedAt: OPENED, step: 3, total: 5, error },
      OPENED
    );
    expect(page).toMatchObject({
      state: 'failed',
      notice: 'Step 3 of 5 stopped with an error.',
      detail: error,
    });
  });
});

describe('the page', () => {
  it('announces only the step line: one live region, and the seconds outside it', () => {
    const html = readFileSync(
      path.resolve(__dirname, '../../main/data-update/data-update.html'),
      'utf8'
    );
    expect(html.match(/role="status"/g)).toHaveLength(1);
    expect(html).toMatch(/<span id="step" role="status">/);
    expect(html).toMatch(/<span id="elapsed">/);
    expect(html).not.toMatch(/aria-live/);
    // No page script: the preload fills it in.
    expect(html).not.toMatch(/<script/);
  });
});
