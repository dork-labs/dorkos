/**
 * What the start-up page says: the elapsed format, an update's named step and
 * its bar, a start with no update (its step's name only), the state before the
 * step is known, and the failed screen's lines by kind of start. Pure; the page
 * itself is checked for its one live region.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import type { DataUpdateView, StartKind } from '../../shared/data-update-page';
import {
  describeDataUpdateView,
  failedNotice,
  formatElapsed,
  PLAIN_START_CLOCK_DELAY_MS,
} from '../data-update-view';

const OPENED = 1_000_000;
const running = (
  step: number | null,
  total: number | null,
  kind: StartKind = 'update'
): DataUpdateView => ({
  state: 'running',
  kind,
  openedAt: OPENED,
  step,
  total,
});
const failed = (
  over: Partial<Extract<DataUpdateView, { state: 'failed' }>> = {}
): DataUpdateView => ({
  state: 'failed',
  kind: 'update',
  openedAt: OPENED,
  step: 2,
  total: 4,
  cause: 'error',
  changed: false,
  error: 'SQLITE_FULL: database or disk is full',
  ...over,
});
const html = () =>
  readFileSync(path.resolve(__dirname, '../../main/data-update/data-update.html'), 'utf8');

describe('formatElapsed', () => {
  it('writes seconds, then minutes and seconds, then hours and minutes, dropping zero parts', () => {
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
  it('names the step, counts it, draws one segment per step, and times since the window opened', () => {
    expect(describeDataUpdateView(running(1, 4), OPENED + 130_000)).toMatchObject({
      state: 'running',
      runningTitle: 'Updating your data',
      stepName: 'Backing up',
      step: 'Step 1 of 4',
      elapsed: '2 min 10 s',
      segments: ['now', 'todo', 'todo', 'todo'],
    });
    expect(describeDataUpdateView(running(4, 4), OPENED)).toMatchObject({
      stepName: 'Starting DorkOS',
      segments: ['done', 'done', 'done', 'now'],
    });
  });

  it('shows only the time while the step or total is unknown: no step, no bar', () => {
    for (const view of [running(null, null), running(null, 4), running(null, null, 'start')]) {
      const page = describeDataUpdateView(view, OPENED + 12_000);
      expect(page).toMatchObject({ stepName: null, step: null, segments: [], elapsed: '12 s' });
    }
  });

  it('names the step of a start with no update, with no count, no bar and no update note', () => {
    for (const kind of ['start', 'setup'] as const) {
      expect(describeDataUpdateView(running(3, null, kind), OPENED + 65_000)).toMatchObject({
        runningTitle: 'Starting DorkOS',
        note: '',
        stepName: 'Checking open chats',
        step: null,
        segments: [],
        elapsed: '1 min 5 s',
      });
    }
    // A first install's setup counts its steps, but only the start's own two are named.
    expect(describeDataUpdateView(running(2, 4, 'setup'), OPENED).stepName).toBeNull();
    // Step 4 is named like the title, so only the time shows under it.
    expect(describeDataUpdateView(running(4, null, 'start'), OPENED + 75_000)).toMatchObject({
      runningTitle: 'Starting DorkOS',
      stepName: null,
      elapsed: '1 min 15 s',
    });
  });

  it('shows no clock on a start with no update until it has run 5 s; an update counts at once', () => {
    for (const kind of ['start', 'setup'] as const) {
      const at = (ms: number) => describeDataUpdateView(running(3, null, kind), OPENED + ms);
      expect(at(4_999)).toMatchObject({ stepName: 'Checking open chats', elapsed: '' });
      expect(at(PLAIN_START_CLOCK_DELAY_MS).elapsed).toBe('5 s');
    }
    expect(describeDataUpdateView(running(1, 4), OPENED + 1_000).elapsed).toBe('1 s');
  });
});

describe('the failed screen', () => {
  it('names the step that stopped, says nothing changed, and shows the error’s first line', () => {
    const error =
      'SqliteError: no such column: agent_id\n    at Database.prepare (made-up.js:1:1)\n';
    expect(describeDataUpdateView(failed({ error }), OPENED)).toMatchObject({
      title: 'Couldn’t update your data',
      dataNote: 'Nothing was changed. Your data is as it was.',
      notice: 'Step 2 of 4 stopped with an error.',
      detail: 'SqliteError: no such column: agent_id',
    });
  });

  it('says the start failed once the data was updated, and that the data was', () => {
    expect(describeDataUpdateView(failed({ step: 3, changed: true }), OPENED)).toMatchObject({
      title: 'Couldn’t start DorkOS',
      dataNote: 'Your data was updated.',
      notice: 'Step 3 of 4 stopped with an error.',
    });
  });

  it('words a first install as setup, and says nothing about the data', () => {
    const setup = (over: Partial<Extract<DataUpdateView, { state: 'failed' }>>) =>
      describeDataUpdateView(failed({ kind: 'setup', ...over }), OPENED);
    expect(setup({ step: null, total: null })).toMatchObject({
      title: 'Couldn’t set up your data',
      dataNote: '',
      notice: 'Setup stopped with an error.',
    });
    expect(setup({}).notice).toBe('Step 2 of 4 stopped with an error.');
  });

  it('words a start with no update as the start, never the data', () => {
    const start = (cause: 'error' | 'stalled' | 'too-long') =>
      describeDataUpdateView(
        failed({ kind: 'start', step: 3, total: null, cause, error: 'port in use' }),
        OPENED
      );
    expect(start('error')).toMatchObject({
      title: 'Couldn’t start DorkOS',
      dataNote: '',
      notice: 'DorkOS stopped with an error while starting.',
      detail: 'port in use',
    });
    expect(start('stalled').notice).toBe('DorkOS stopped responding while starting.');
  });

  it('uses the start-up wording for a stop in the last step, the start itself', () => {
    const starting = (cause: 'stalled' | 'too-long') =>
      describeDataUpdateView(failed({ step: 4, cause, changed: true }), OPENED);
    expect(starting('stalled')).toMatchObject({
      notice: 'DorkOS stopped responding while starting.',
      detail: '',
    });
    expect(starting('too-long').notice).toBe(
      'DorkOS took over 30 minutes to start, so it was stopped.'
    );
    const error = describeDataUpdateView(failed({ step: 4, changed: true }), OPENED);
    expect(error.notice).toBe('Step 4 of 4 stopped with an error.');
  });

  it('says why it stopped, naming the step when it is known', () => {
    expect(failedNotice('stalled', 'Step 2 of 4')).toBe('Step 2 of 4 stopped responding.');
    expect(failedNotice('stalled', null)).toBe('The update stopped responding.');
    expect(failedNotice('too-long', 'Step 2 of 4')).toBe(
      'Step 2 of 4 took too long, so it was stopped.'
    );
    expect(failedNotice('too-long', null)).toBe('The update took too long, so it was stopped.');
    expect(failedNotice('error', null)).toBe('The update stopped with an error.');
  });

  it('clamps the error to three lines and keeps the buttons in view', () => {
    expect(html()).toMatch(/\.mp-detail \{[^}]*-webkit-line-clamp: 3/);
    expect(html()).toMatch(/\.mp-actions \{[^}]*flex-shrink: 0/);
  });
});

describe('the page', () => {
  it('announces only the step line: one live region, and the seconds outside it', () => {
    const page = html();
    expect(page.match(/role="status"/g)).toHaveLength(1);
    const status = page.slice(page.indexOf('role="status"'), page.indexOf('id="elapsed"'));
    expect(status).toMatch(/id="step-name"[\s\S]*id="step-count"[\s\S]*><\/span\s*>/);
    expect(page).not.toMatch(/aria-live/);
    // No page script: the preload fills it in.
    expect(page).not.toMatch(/<script/);
  });
});
