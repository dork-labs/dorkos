/**
 * What a to-do row says about its run (DOR-5705): a hold names the switch that causes it, in the
 * switch's own words.
 */
import { describe, expect, it } from 'vitest';
import { runLabel } from '../lib/todo-run-labels';

describe('runLabel', () => {
  it('names the switch that holds it, in the words the switch uses', () => {
    expect(runLabel({ state: 'held', reason: 'off' })).toContain('Start to-dos on their own');
  });

  it.each([
    [{ state: 'running', reason: null }, 'Running'],
    [{ state: 'ran', reason: null }, 'Ran; waiting for an answer'],
    [{ state: 'not-started', reason: null }, 'Not started'],
    [{ state: 'held', reason: 'stopped' }, "Held: every agent's to-dos are stopped"],
  ] as const)('reads %o as %s', (run, words) => {
    expect(runLabel(run)).toBe(words);
  });
});
