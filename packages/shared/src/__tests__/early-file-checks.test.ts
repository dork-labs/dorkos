/**
 * A computer whose file checks were never handed in refuses every tool that names a file on it,
 * and a check that throws leaves the answer to the tool's own handler, which asks again.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  EARLY_FILE_CHECKED,
  earlyFileRefusal,
  setEarlyFileChecks,
  type EarlyFileChecks,
} from '../early-file-checks.js';

afterEach(() => setEarlyFileChecks(undefined));

describe('earlyFileRefusal', () => {
  it('refuses each listed tool while nothing is filled in, and no other', () => {
    for (const id of EARLY_FILE_CHECKED) {
      expect(earlyFileRefusal(id, {}, {})).toMatch(/did not run/u);
    }
    expect(earlyFileRefusal('rooms.read', {}, {})).toBeNull();
  });

  it('answers from the check of that tool, and lets a call on when the check throws', () => {
    const allow = () => null;
    const checks: EarlyFileChecks = {
      session_start: allow,
      'ui.control': allow,
      'ui.read_canvas_document': () => {
        throw new Error('unreadable');
      },
      'rooms.post': (_input, caller) => `not from ${caller.cwd}`,
    };
    setEarlyFileChecks(checks);
    expect(earlyFileRefusal('rooms.post', {}, { cwd: '/work' })).toBe('not from /work');
    expect(earlyFileRefusal('ui.control', {}, {})).toBeNull();
    expect(earlyFileRefusal('ui.read_canvas_document', {}, {})).toBeNull();
  });
});
