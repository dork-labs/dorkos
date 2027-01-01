import { describe, expect, it } from 'vitest';
import { readableSummary } from '../lib/activity-summary';

/** A local wall-clock time as the ISO string the server writes. */
const iso = (day: number, hour: number) => new Date(2026, 11, day, hour, 0).toISOString();

const read = (summary: string, actorLabel = 'Forge') =>
  readableSummary({ summary, actorLabel, occurredAt: iso(30, 9) });

describe('readableSummary', () => {
  it('says a time on the row’s own day as a clock time', () => {
    expect(read(`Held an urgent message until ${iso(30, 15)}: six this hour.`)).toMatch(
      /^Held an urgent message until 3:00\sPM: six this hour\.$/
    );
  });

  it('adds the day when the time falls on another one', () => {
    expect(read(`Held a message for ${iso(31, 9)}, the start of their hours.`)).toMatch(
      /^Held a message for Dec 31, 9:00\sAM, the start of their hours\.$/
    );
  });

  it('adds the year when the time falls in another one', () => {
    expect(read(`Held a message until ${iso(32, 9)}.`)).toMatch(
      /^Held a message until Jan 1, 2027, 9:00\sAM\.$/
    );
  });

  it('reads every time in a summary, and leaves a bare date alone', () => {
    expect(read(`From ${iso(30, 10)} to ${iso(30, 11)}, since 2026-12-01.`)).toMatch(
      /^From 10:00\sAM to 11:00\sAM, since 2026-12-01\.$/
    );
  });

  it('drops the actor’s name from the front, since the row already says it', () => {
    expect(read('Forge ran a task.')).toBe('Ran a task.');
    const long = 'Quarterly Revenue Reconciliation Helper';
    expect(read(`${long} ran a task.`, long)).toBe('Ran a task.');
  });

  it.each([
    ['Claude Code connected.', 'Claude'],
    ['Forge and Ada swapped rooms.', 'Forge'],
    ['Forge was paused.', 'Forge'],
    ['Forgery check passed.', 'Forge'],
    ['Ran a task.', ''],
  ])('keeps %s as written', (summary, actor) => {
    expect(read(summary, actor)).toBe(summary);
  });
});
